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
const historicos131 = require('../fixtures/cache-evaluacion-131.json');
let fila;
let registros;
const oferta = { id: 9, titulo: 'Desarrollo junior', descripcion: 'Aplicaciones con TypeScript', modalidad: 'remoto', nivel_requerido: 'junior', plataforma: 'linkedin' };

beforeEach(() => {
    jest.clearAllMocks();
    registros = new Map();
    fila = { nombre: 'Perfil sintético', nivel_experiencia: 'junior', stack_tecnologico: ['TypeScript'], zonas_preferidas: ['CABA'], modelo_ia: 'deepseek-v4-flash', usar_prompt_personalizado: false };
    preferencias.obtenerPreferencias.mockImplementation(async () => ({ ...fila }));
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue('{"match":true,"porcentaje":80,"razon":"Compatible"}');
    // Ejecuto el modelo real de caché sobre un almacenamiento pg simulado con estado.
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

test.each([
    ['Se requiere Docker, Redis deseable', 'Se requiere Docker'],
    ['Se requiere Docker, Redis deseable', 'Docker, Redis deseable'],
    ['Se requiere Docker, Redis deseable', 'Docker, Redis'],
    ['Se requiere Docker y se valora Redis', 'Docker y se valora Redis'],
    ['Se requiere Docker y se valora Redis', 'Docker y se valora'],
    ['Se requiere Docker y es deseable Redis', 'Se requiere Docker y es deseable Redis'],
    ['Se requiere Docker y es deseable Redis', 'Docker'],
    ['Se requiere Docker y es deseable Redis', 'Se requiere Docker'],
    ['Se requiere Docker y es deseable Redis', 'Docker y es deseable Redis'],
    ['Se requiere Docker y valoramos Redis', 'Se requiere Docker'],
    ['Se requiere Docker y valoramos Redis', 'Docker'],
    ['Se requiere Docker y valoramos Redis', 'Docker y valoramos Redis'],
    ['Se requiere Docker y valoramos Redis y Kafka', 'Docker'],
    ['Se requiere Docker (Redis deseable)', 'Se requiere Docker'],
    ['Se requiere Docker (Redis deseable)', 'Docker'],
    ['Se requiere Docker (Redis deseable)', 'Docker (Redis deseable)'],
    ['Se requiere Docker y valoramos Redis o Kafka', 'Docker y valoramos Redis o Kafka'],
    ['Se requiere Docker (Redis o Kafka deseables)', 'Docker (Redis o Kafka deseables)'],
    ['Se requiere Docker (Redis o Kafka son opcionales)', 'Docker'],
    ['Se requiere Docker (Redis, Kafka o RabbitMQ deseables)', 'Se requiere Docker'],
    ['Se requiere Docker (Redis es muy deseable)', 'Se requiere Docker'],
    ['Se requiere Docker (Redis es muy deseable)', 'Docker (Redis es muy deseable)'],
    ['Se requiere Docker (también Redis es muy deseable)', 'Se requiere Docker'],
    ['Se requiere Docker (Ansible, opcional)', 'Se requiere Docker'],
    ['Se requiere Docker (Redis, no obligatorio)', 'Se requiere Docker'],
    ['Se requiere Docker (Node.js y npm son muy deseables)', 'Se requiere Docker'],
    ['Se requiere Docker (Redis intermedio-avanzado, no obligatorio)', 'Se requiere Docker'],
    ['Se requiere Docker (Redis de nivel básico o intermedio, opcional)', 'Se requiere Docker'],
    ['Se requiere Docker (Redis básico/intermedio, opcional)', 'Se requiere Docker'],
])('T6/S3: la duda obligatoria conserva el mismo resultado al releer caché: %s / %s', async (clausula, evidenciaOferta) => {
    const extracto = { ...oferta, descripcion: `Desarrollo web con TypeScript. ${clausula}. Consulte el aviso completo.`,
        descripcion_completitud: 'parcial' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 85, razon: 'Afinidad técnica.',
        explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [{ requisito: 'Docker', tipo: 'obligatorio',
            evidencia_oferta: evidenciaOferta, evidencia_perfil: '', explicacion: 'No consta en el perfil.' }] } }));

    const fresco = await servicio.evaluarOferta(extracto);
    const almacenado = structuredClone([...registros]);
    pool.query.mockClear();
    const releido = await servicio.evaluarOferta(extracto);
    expect(pool.query.mock.calls.map(([sql]) => sql)).toEqual([expect.stringContaining('SELECT resultado')]);

    expect(fresco).toMatchObject({ match: true, pendiente: true, porcentaje: 85, firma_criterios_evaluacion: expect.any(String),
        razon: 'Pendiente de confirmación: Docker; Información suficiente de la oferta. Afinidad técnica estimada: 85%.',
        explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [
            expect.objectContaining({ requisito: 'Docker', tipo: 'obligatorio', evidencia_oferta: evidenciaOferta, evidencia_perfil: '' }),
            expect.objectContaining({ requisito: 'Información suficiente de la oferta', tipo: 'desconocido' }),
        ] } });
    expect(fresco.aviso_insuficiente).toBeUndefined();
    expect(almacenado).toHaveLength(1);
    expect(almacenado[0][1]).toEqual(fresco);
    expect(releido).toEqual(fresco);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect([...registros]).toEqual(almacenado);
});

test.each([
    'Se requiere Docker y valoramos Redis',
    'Se requiere Docker (Redis deseable)',
    'Se requiere Docker y valoramos Redis o Kafka',
    'Se requiere Docker (Redis o Kafka deseables)',
    'Se requiere Docker (Redis es muy deseable)',
    'Se requiere Docker (también Redis es muy deseable)',
    'Se requiere Docker (Ansible, opcional)',
    'Se requiere Docker (Redis, no obligatorio)',
    'Se requiere Docker (Node.js y npm son muy deseables)',
    'Se requiere Docker (Redis intermedio-avanzado, no obligatorio)',
    'Se requiere Docker (Redis de nivel básico o intermedio, opcional)',
    'Se requiere Docker (Redis básico/intermedio, opcional)',
])('T6/S3: releo una duda obligatoria ya firmada sin reclasificarla: %s', async clausula => {
        const referencia = { ...oferta, descripcion: 'Se requiere Docker, Redis deseable.', descripcion_completitud: 'parcial' };
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 85, razon: 'Afinidad técnica.',
            explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [{ requisito: 'Docker', tipo: 'obligatorio',
                evidencia_oferta: 'Se requiere Docker', evidencia_perfil: '', explicacion: 'No consta en el perfil.' }] } }));
        const firmada = await servicio.evaluarOferta(referencia);
        expect(firmada.explicacion.por_confirmar[0]).toMatchObject({ requisito: 'Docker', tipo: 'obligatorio' });
        const extracto = { ...referencia, descripcion: `${clausula}.` };
        await cache.guardarCache(cache.crearHashOferta(extracto), firmada.firma_criterios_evaluacion, fila.modelo_ia, firmada);
        const registrosPrevios = structuredClone([...registros]);
        proveedor.consultarDeepSeek.mockClear();
        pool.query.mockClear();

        const releida = await servicio.evaluarOferta(extracto);
        expect(pool.query.mock.calls.map(([sql]) => sql)).toEqual([expect.stringContaining('SELECT resultado')]);
        expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
        expect([...registros]).toEqual(registrosPrevios);
        expect(releida).toEqual(firmada);
    },
);

test.each([
    'Se requiere Docker (no obligatorio, pero deseable)',
    'Se requiere Docker (es muy deseable)',
    'Se requiere Docker (recomendado, no obligatorio)',
    'Se requiere Docker (recomendado, no excluyente)',
    'Se requiere Docker (aconsejable pero opcional)',
    'Se requiere Docker (aconsejable, pero opcional)',
    'Se requiere Docker (Básico, no obligatorio)',
    'Se requiere Docker (Intermedio, opcional)',
    'Se requiere Docker (Avanzado, opcional)',
    'Se requiere Docker (Intermedio-avanzado, no obligatorio)',
    'Se requiere Docker (Node.js y básico-intermedio son muy deseables)',
    'Se requiere Docker (Básico/intermedio, opcional)',
    'Se requiere Docker (Node.js y básico/intermedio son muy deseables)',
])('T6/S3: un inciso propio sin sujeto no contamina caché ni sobrescribe el veredicto previo: %s', async clausula => {
    const extracto = { ...oferta, descripcion: `Desarrollo web con TypeScript. ${clausula}. Consulte el aviso completo.`,
        descripcion_completitud: 'parcial', estado_evaluacion: 'aprobada', razon_evaluacion: 'Veredicto sintético previo.',
        porcentaje_match: 91, fecha_evaluacion: '2026-01-01T00:00:00Z', explicacion_evaluacion: null, evaluacion_error_mensaje: null };
    const { construirIdentidadEvaluacion } = require('../../src/servicios/evaluacion/identidad-evaluacion');
    extracto.firma_criterios_evaluacion = construirIdentidadEvaluacion(extracto, fila).firma_criterios_evaluacion;
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 85, razon: 'Afinidad técnica.',
        explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [{ requisito: 'Docker', tipo: 'obligatorio',
            evidencia_oferta: 'Se requiere Docker', evidencia_perfil: '', explicacion: 'No consta en el perfil.' }] } }));

    const fresco = await servicio.evaluarOferta(extracto);
    expect(fresco).toMatchObject({ aviso_insuficiente: true, firma_criterios_evaluacion: null,
        explicacion: { por_confirmar: expect.arrayContaining([
            expect.objectContaining({ requisito: 'Docker', tipo: 'deseable' }),
        ]) } });
    expect(registros.size).toBe(0);

    let guardada = { ...extracto };
    ofertas.registrarErrorEvaluacion.mockImplementation(async (_id, aviso) => {
        guardada = { ...guardada, evaluacion_error_mensaje: aviso };
        return guardada;
    });
    ofertas.actualizarEvaluacion.mockImplementation(async (_id, estado, razon, porcentaje, error, _prioridad, nuevaFirma, explicacion) => {
        guardada = { ...guardada, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje,
            evaluacion_error_mensaje: error, firma_criterios_evaluacion: nuevaFirma, explicacion_evaluacion: explicacion };
        return guardada;
    });

    const resumen = await servicio.evaluarOfertasPendientes([extracto], undefined, { idsPermitidos: new Set([extracto.id]) });
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledWith(extracto.id, 'AVISO_INSUFICIENTE', extracto.descripcion);
    expect(guardada).toEqual({ ...extracto, evaluacion_error_mensaje: 'AVISO_INSUFICIENTE' });
    expect(registros.size).toBe(0);
    expect(resumen).toMatchObject({ procesadas: 1, evaluadas: 0, por_confirmar: 0, aprobadas: 0, rechazadas: 0, errores: 0,
        detalle: [{ id: extracto.id, estado: 'pendiente', error: false, situacion: 'sin_evaluar', porcentaje_match: null,
            razon: 'Aviso insuficiente para confirmar los requisitos de la oferta.' }] });
});

test.each([
    'Se requiere Docker (no obligatorio, pero deseable)',
    'Se requiere Docker (es muy deseable)',
    'Se requiere Docker (recomendado, no obligatorio)',
    'Se requiere Docker (recomendado, no excluyente)',
    'Se requiere Docker (aconsejable pero opcional)',
    'Se requiere Docker (aconsejable, pero opcional)',
    'Se requiere Docker (Básico, no obligatorio)',
    'Se requiere Docker (Intermedio, opcional)',
    'Se requiere Docker (Avanzado, opcional)',
    'Se requiere Docker (Intermedio-avanzado, no obligatorio)',
    'Se requiere Docker (Node.js y básico-intermedio son muy deseables)',
    'Se requiere Docker (Básico/intermedio, opcional)',
    'Se requiere Docker (Node.js y básico/intermedio son muy deseables)',
])('T6/S3: al releer caché precargada de un inciso propio sin sujeto degrada Docker a deseable: %s', async clausula => {
    const referencia = { ...oferta, descripcion: 'Se requiere Docker, Redis deseable.', descripcion_completitud: 'parcial' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 85, razon: 'Afinidad técnica.',
        explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [{ requisito: 'Docker', tipo: 'obligatorio',
            evidencia_oferta: 'Se requiere Docker', evidencia_perfil: '', explicacion: 'No consta en el perfil.' }] } }));
    const firmada = await servicio.evaluarOferta(referencia);
    expect(firmada.explicacion.por_confirmar[0]).toMatchObject({ requisito: 'Docker', tipo: 'obligatorio' });
    const extracto = { ...referencia, descripcion: `${clausula}.` };
    await cache.guardarCache(cache.crearHashOferta(extracto), firmada.firma_criterios_evaluacion, fila.modelo_ia, firmada);
    const registrosPrevios = structuredClone([...registros]);
    proveedor.consultarDeepSeek.mockClear();
    pool.query.mockClear();

    const releida = await servicio.evaluarOferta(extracto);
    expect(pool.query.mock.calls.map(([sql]) => sql)).toEqual([expect.stringContaining('SELECT resultado')]);
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect([...registros]).toEqual(registrosPrevios);
    expect(releida.explicacion.por_confirmar).toEqual(expect.arrayContaining([
        expect.objectContaining({ requisito: 'Docker', tipo: 'deseable' }),
    ]));
    expect(releida.razon).toBe('Pendiente de confirmación: Información suficiente de la oferta. Afinidad técnica estimada: 85%.');
});

const carrera126 = 'Licenciatura en Sistemas';
const estudiante126 = `Estudiante de ${carrera126}`;
const perfilEstudiante126 = `Soy estudiante de ${carrera126}.`;

async function evaluarCasoAcademico126(aviso, requisito, perfil, citaPerfil = perfil, opciones = {}) {
    const avisoSintetico = Object.freeze({ id: 126, titulo: 'Desarrollo TypeScript Junior',
        descripcion: opciones.descripcion || `Desarrollo con TypeScript. Requisito obligatorio: ${aviso}.`,
        modalidad: 'remoto', descripcion_completitud: 'completa' });
    fila = Object.freeze({ stack_tecnologico: Object.freeze(['TypeScript']), perfil_profesional: perfil,
        zonas_preferidas: Object.freeze([]) });
    const cumplido = { requisito, tipo: opciones.tipo || 'obligatorio', evidencia_oferta: requisito,
        evidencia_perfil: citaPerfil, explicacion: 'Coincidencia declarada.' };
    const explicacion = { cumplidos: [cumplido], no_cumplidos: [], por_confirmar: [], exclusiones: [] };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 80,
        razon: 'Afinidad técnica y requisito académico respaldados.', explicacion }));
    return { avisoSintetico, explicacion, resultado: await servicio.evaluarOferta(avisoSintetico, undefined, undefined, fila) };
}

test('#126: la condición literal de estudiante conserva el cumplimiento al evaluar y al releer caché', async () => {
    const { avisoSintetico, explicacion, resultado } = await evaluarCasoAcademico126(estudiante126, estudiante126, perfilEstudiante126);
    const almacenado = [...registros.values()][0];
    expect(almacenado).toBeDefined();
    const copia = structuredClone(almacenado);
    const releido = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, fila);
    expect(releido).toEqual(resultado);
    expect([...registros.values()]).toEqual([copia]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(resultado).toMatchObject({ match: true, porcentaje: 80, explicacion });
    expect(resultado.pendiente).not.toBe(true);
    expect(resultado.error).toBeUndefined();
});

test.each([
    ['antes de #126', '09fcf9cf8f829453f0857052bd805b7fe2e794e37279ed3031494ffae40e9593'],
    ['antes de la guía #130', '4e28c9a7b03e7e9597d0d42d8ef1ca8273142f387ab9ed65a305fa17b048e682'],
])('un Por confirmar sin cambios firmado %s no se reabre en un lote ordinario; la selección explícita sí lo evalúa', async (_, firmaHistorica) => {
    const { avisoSintetico, resultado } = await evaluarCasoAcademico126(estudiante126, estudiante126, perfilEstudiante126);
    const historica = { ...avisoSintetico, estado_evaluacion: 'pendiente', fecha_evaluacion: '2026-01-01',
        razon_evaluacion: 'Pendiente de confirmación: requisito académico.', porcentaje_match: 80,
        // Firmas del caso sintético archivadas antes de los cambios de prompt.
        firma_criterios_evaluacion: firmaHistorica,
        explicacion_evaluacion: { por_confirmar: [{ requisito: estudiante126 }],
            hash_oferta: '8950207f92181e71646414e0b5fb207d8eeee1da9edff0a43964efd926fdb6ab' } };
    expect(resultado.firma_criterios_evaluacion).not.toBe(historica.firma_criterios_evaluacion);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([historica]);
    jest.clearAllMocks();
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 0, errores: 0 });
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
    expect(await servicio.evaluarOfertasPendientes([historica])).toMatchObject({ total: 1, aprobadas: 1, errores: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(proveedor.consultarDeepSeek.mock.calls[0][0]).toContain('Escribí sólo el nombre del requisito en "requisito" y poné la obligatoriedad en "tipo"');
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(0, 2)).toEqual([126, 'aprobada']);
});

test('el título obligatorio sigue cumplido ante una afirmación autónoma de título obtenido', async () => {
    const { resultado, explicacion } = await evaluarCasoAcademico126(carrera126, carrera126, `Obtuve la ${carrera126}.`);
    expect(resultado).toMatchObject({ match: true, porcentaje: 80, explicacion });
    expect(resultado.pendiente).not.toBe(true);
});

test.each([
    [carrera126, carrera126, perfilEstudiante126],
    [`Egreso de ${carrera126}`, estudiante126, perfilEstudiante126],
    [`Egreso de ${carrera126} (ser ${estudiante126.toLowerCase()} no alcanza)`, estudiante126, perfilEstudiante126],
    [`«${estudiante126}»`, estudiante126, perfilEstudiante126],
    [estudiante126, estudiante126, 'Soy estudiante de Licenciatura en Informática.'],
    [estudiante126, estudiante126, `«${perfilEstudiante126}»`],
    [estudiante126, estudiante126, `¿${perfilEstudiante126.slice(0, -1)}?`],
    [estudiante126, estudiante126, `No ${perfilEstudiante126.toLowerCase()}`],
    [estudiante126, estudiante126, `Si ${perfilEstudiante126.toLowerCase()}`],
    [estudiante126, estudiante126, `Planeo ser estudiante de ${carrera126}.`],
    [estudiante126, estudiante126, `Experiencia en TypeScript. ${perfilEstudiante126}`],
])('no acredita una condición académica distinta o no autónoma: %s / %s / %s', async (aviso, requisito, perfil) => {
    const { resultado } = await evaluarCasoAcademico126(aviso, requisito, perfil, perfilEstudiante126);
    expect(resultado).toMatchObject({ pendiente: true, porcentaje: 80,
        explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [expect.objectContaining({ requisito })] } });
    expect(resultado.error).toBeUndefined();
});

const dudaOfertaSinRespaldo = { requisito: 'Información suficiente de la oferta', tipo: 'desconocido', evidencia_oferta: '', evidencia_perfil: '' };

test.each([
    [`Ejemplo:\nRequisito obligatorio: ${estudiante126}.`, dudaOfertaSinRespaldo],
    [`~~~\nRequisito obligatorio: ${estudiante126}.\n~~~`],
    [`<q>\nRequisito obligatorio: ${estudiante126}.\n</q>`, dudaOfertaSinRespaldo],
    [`Requisitos obligatorios:\n- ${estudiante126}\n  con título obtenido al momento de ingresar.`],
    [`Requisitos obligatorios:\n- ${estudiante126}\n  o de Ingeniería en Informática.`],
    [`Se requiere ser ${estudiante126.toLowerCase()}\nsolo para el equipo de capacitación. La vacante corresponde al equipo de soporte.`],
    [`Requisito obligatorio: ${estudiante126}. Esta condición ya no se exige.`],
    [`Sólo para el equipo de Datos:\nRequisito obligatorio: ${estudiante126}.`],
])('no aísla una exigencia aparente de su contexto en el aviso: %s', async (descripcion, duda = { requisito: estudiante126 }) => {
    const { resultado } = await evaluarCasoAcademico126(null, estudiante126, perfilEstudiante126, perfilEstudiante126,
        { descripcion: `Desarrollo con TypeScript.\n${descripcion}` });
    expect(resultado).toMatchObject({ match: true, porcentaje: 80, pendiente: true,
        explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [expect.objectContaining(duda)] } });
    expect(resultado.error).toBeUndefined();
});

test.each(['deseable', 'desconocido'])('la reclasificación a %s no acredita un egreso exigido', async tipo => {
    const { resultado } = await evaluarCasoAcademico126(`Egreso de ${carrera126}`, estudiante126, perfilEstudiante126,
        perfilEstudiante126, { tipo });
    expect(resultado).toMatchObject({ match: true, porcentaje: 80, pendiente: true,
        explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [expect.objectContaining({ tipo: 'obligatorio' })] } });
    expect(resultado.error).toBeUndefined();
});

test.each([
    [`Se requiere ser ${estudiante126.toLowerCase()}.`, `Actualmente soy estudiante de ${carrera126}.`],
    [`Se requiere:\n- ${estudiante126}.`, perfilEstudiante126],
    [`Se requiere:\n-\t${estudiante126}.`, perfilEstudiante126],
])('acredita la variante literal y actual de estudiante: %s', async (aviso, perfil) => {
    const { resultado, explicacion } = await evaluarCasoAcademico126(null, estudiante126, perfil, perfil,
        { descripcion: `Desarrollo con TypeScript.\n${aviso}` });
    expect(resultado).toMatchObject({ match: true, porcentaje: 80, explicacion });
    expect(resultado.pendiente).not.toBe(true);
});

test.each(['Estudiante de Ingeniería en Computación y Sistemas', 'Gestión de estudiantes'])(
    'conserva la acreditación literal en avisos sin ambigüedad: %s', async requisito => {
        const perfil = requisito.startsWith('Estudiante') ? `Soy ${requisito.toLowerCase()}.` : `${requisito}.`;
        const { resultado, explicacion } = await evaluarCasoAcademico126(requisito, requisito, perfil);
        expect(resultado).toMatchObject({ match: true, porcentaje: 80, explicacion });
        expect(resultado.pendiente).not.toBe(true);
    }
);

test.each([
    `Requisito obligatorio: ${estudiante126}. Para cumplir esta condición también es obligatorio contar con el título de ${carrera126}.`,
    `Requisitos obligatorios:\n- ${estudiante126}\n\ncon título obtenido al momento de ingresar.`,
    `Requisito obligatorio: ${estudiante126}. Esta condición quedó eliminada de la vacante.`,
    `Requisito obligatorio: ${estudiante126}. Aplica exclusivamente a la vacante de pasantía. Esta búsqueda es para soporte.`,
    `Exclusivo para el equipo de Datos:\nRequisito obligatorio: ${estudiante126}.\nLa vacante corresponde al equipo de Soporte.`,
])('auditoría #127: no acredita un fragmento académico %s', async cuerpo => {
    const caso = await evaluarCasoAcademico126(null, estudiante126, perfilEstudiante126, perfilEstudiante126,
        { descripcion: `Desarrollo con TypeScript.\n${cuerpo}` });
    expect(caso.resultado).toMatchObject({ match: true, porcentaje: 80, pendiente: true,
        explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [expect.objectContaining({ tipo: 'obligatorio' })] } });
    expect(caso.resultado.error).toBeUndefined();
    const antes = structuredClone([...registros]);
    await expect(servicio.evaluarOferta(caso.avisoSintetico, undefined, undefined, fila)).resolves.toEqual(caso.resultado);
    expect([...registros]).toEqual(antes);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    [`Requisito obligatorio: Egreso de ${carrera126}. Se valora ser ${estudiante126.toLowerCase()}.`, true],
    [`Es obligatorio contar con el título de ${carrera126}.`, false],
])('auditoría #127: contrasta el título aunque el modelo sólo informe un deseable %s', async (cuerpo, deseable) => {
    const caso = await evaluarCasoAcademico126(null, estudiante126, perfilEstudiante126, perfilEstudiante126,
        { descripcion: `Desarrollo con TypeScript. ${cuerpo}`, tipo: 'deseable' });
    expect(caso.resultado).toMatchObject({ match: true, porcentaje: 80, pendiente: true,
        explicacion: { no_cumplidos: [], exclusiones: [], por_confirmar: [expect.objectContaining({ tipo: 'obligatorio',
            requisito: expect.not.stringMatching(/^estudiante/i) })] } });
    expect(caso.resultado.explicacion.cumplidos).toEqual(deseable ? caso.explicacion.cumplidos : []);
    expect(caso.resultado.error).toBeUndefined();
    const antes = structuredClone([...registros]);
    await expect(servicio.evaluarOferta(caso.avisoSintetico, undefined, undefined, fila)).resolves.toEqual(caso.resultado);
    expect([...registros]).toEqual(antes);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('auditoría #127: si cursada y egreso son obligatorios, acreditar una no acredita el otro', async () => {
    const caso = await evaluarCasoAcademico126(null, estudiante126, perfilEstudiante126, perfilEstudiante126, {
        descripcion: `Desarrollo con TypeScript. Requisito obligatorio: Egreso de ${carrera126}. Requisito obligatorio: ${estudiante126}.`,
    });
    expect(caso.resultado).toMatchObject({ match: true, porcentaje: 80, pendiente: true,
        explicacion: { cumplidos: caso.explicacion.cumplidos, no_cumplidos: [], exclusiones: [],
            por_confirmar: [expect.objectContaining({ tipo: 'obligatorio', requisito: expect.stringMatching(/^egreso/i) })] } });
    const antes = structuredClone([...registros]);
    await expect(servicio.evaluarOferta(caso.avisoSintetico, undefined, undefined, fila)).resolves.toEqual(caso.resultado);
    expect([...registros]).toEqual(antes);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    [`Requisito obligatorio: ${estudiante126}.\n\nModalidad de trabajo: remota.`, true, false],
    [`Requisito obligatorio: ${estudiante126}. Para postularte, enviá tu CV.`, true, false],
    [`Se requiere:\n- ${estudiante126}.\n- TypeScript.`, true, false],
    [`Requisito obligatorio: ${estudiante126}. Requisito obligatorio: Egreso de ${carrera126}.`, true, true],
    [`La búsqueda actual es para soporte. La condición siguiente corresponde al puesto de pasantía. Requisito obligatorio: ${estudiante126}.`, false, true],
    [`La condición de estudiante se eliminó. Reproducimos a continuación el texto eliminado. Requisito obligatorio: ${estudiante126}.`, false, true],
])('reauditoría #127: contrasta el contexto del requisito sin depender de su posición: %s', async (descripcion, cumplido, pendiente) => {
    const caso = await evaluarCasoAcademico126(null, estudiante126, perfilEstudiante126, perfilEstudiante126,
        { descripcion: `Desarrollo con TypeScript.\n${descripcion}` });
    expect(caso.resultado).toMatchObject({ match: true, porcentaje: 80, explicacion: { no_cumplidos: [], exclusiones: [] } });
    expect(caso.resultado.pendiente === true).toBe(pendiente);
    expect(caso.resultado.explicacion.cumplidos).toEqual(cumplido ? caso.explicacion.cumplidos : []);
    expect(caso.resultado.explicacion.por_confirmar).toEqual(pendiente
        ? [expect.objectContaining({ tipo: 'obligatorio', requisito: cumplido ? expect.stringMatching(/^egreso/i) : estudiante126 })] : []);
    expect(caso.resultado.error).toBeUndefined();
    const antes = structuredClone([...registros]);
    await expect(servicio.evaluarOferta(caso.avisoSintetico, undefined, undefined, fila)).resolves.toEqual(caso.resultado);
    expect([...registros]).toEqual(antes);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each(['Requisitos', 'Requisitos obligatorios'])('reauditoría #127: un egreso explícitamente deseable no se vuelve obligatorio por el encabezado %s', async encabezado => {
    const caso = await evaluarCasoAcademico126(null, estudiante126, perfilEstudiante126, perfilEstudiante126,
        { descripcion: `Desarrollo con TypeScript.\n${encabezado}:\n- Egreso de ${carrera126}.\n- ${estudiante126}.\nEl egreso es deseable.`, tipo: 'deseable' });
    expect(caso.resultado).toMatchObject({ match: true, porcentaje: 80, explicacion: caso.explicacion });
    expect(caso.resultado.pendiente).not.toBe(true);
    expect(caso.resultado.error).toBeUndefined();
    const antes = structuredClone([...registros]);
    await expect(servicio.evaluarOferta(caso.avisoSintetico, undefined, undefined, fila)).resolves.toEqual(caso.resultado);
    expect([...registros]).toEqual(antes);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

const titulo126 = `Requisito obligatorio: Egreso de ${carrera126}.`;
const cursada126 = `Requisito obligatorio: ${estudiante126}.`;

test.each([
    ...['\n', '\n\n'].flatMap(separador => [
        [`${cursada126}${separador}Ya no se exige esta condición.`, false],
        [`${cursada126}${separador}La condición de estudiante ya no es obligatoria.`, false],
        [`Lo que sigue corresponde a una vacante anterior.${separador}${cursada126}`, false],
        [`${cursada126}${separador}Para acreditar este requisito se exige un título obtenido.`, false],
    ]),
    [`Reproducimos a continuación el texto eliminado.\n${titulo126}\n\nLa búsqueda actual es para soporte.\n${cursada126}`, false],
    [`Reproducimos a continuación el texto eliminado.\n${titulo126}\n\nFin del texto eliminado. Esta sección anterior era sólo una referencia.\n\nLa búsqueda actual es para soporte.\n${cursada126}`, true],
    [`${cursada126}\n\nPara acreditar este requisito basta con estar cursando la carrera.`, true],
    ...[' ', '\n\n', '\n\nModalidad de trabajo: remota.\n\n'].flatMap(separador => [
        'La condición de estudiante ya no es obligatoria.',
        'Para acreditar este requisito se exige un título obtenido.',
    ].map(aclaracion => [`${cursada126}${separador}Se requiere ser estudiante de ${carrera126}.${separador}${aclaracion}`, false])),
    [`${cursada126}\n\nModalidad: híbrida.\n\nPara acreditar el requisito de estudiante se exige un título obtenido.`, false],
    ...['', ` Se requiere ser estudiante de ${carrera126}.`].map(repeticion =>
        [`${cursada126}${repeticion}\n\nPostulación: completá el formulario de postulación. Para cumplir este requisito se exige completar todos los campos.`, true]),
    [`${cursada126}\n\nModalidad: remota. Para cumplir este requisito se exige disponer de conexión estable.`, true],
    ...[' ', '\n\n'].map(separador =>
        [`${cursada126}\n\nModalidad de trabajo: remota.${separador}Esta condición ya no se exige.`, true]),
    [`${cursada126}\n\nPara acreditar este requisito se exige ser estudiante de ${carrera126}.`, true],
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nPara cumplir este requisito se exige completar todos los campos del formulario.`, true],
    ...[
        'Enviá tu postulación hasta el viernes.',
        'Requisito obligatorio: TypeScript.',
        'Reproducimos a continuación el texto eliminado. Se requiere ser estudiante de Licenciatura en Informática. Fin del texto eliminado.',
    ].map(intermedio => [`${cursada126}\n\n${intermedio}\n\nPara acreditar el requisito de estudiante se exige un título obtenido.`, false]),
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nLa condición de estudiante ya no es obligatoria.`, false],
    ...['pasantía', 'soporte'].flatMap(puesto => [
        `Para acreditar el requisito de estudiante se exige un título obtenido únicamente para el puesto de ${puesto}.`,
        `La condición de estudiante ya no es obligatoria para el puesto de ${puesto}.`,
    ].map(aclaracion => [`La búsqueda actual es para soporte.\n\n${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\n${aclaracion}`, puesto !== 'soporte'])),
    ...['Licenciatura en Informática', carrera126].map(carrera =>
        [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nLa condición de estudiante ya no es obligatoria para ${carrera}.`, carrera !== carrera126]),
    ...['La condición de estudiante ya no es obligatoria', 'Para acreditar el requisito de estudiante se exige un título obtenido'].map(aclaracion =>
        [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\n${aclaracion} para la Licenciatura en Informática.`, true]),
    [`La búsqueda actual es para soporte. ${cursada126}\nLo indicado a continuación aplica al puesto de pasantía. Se requiere ser estudiante de Licenciatura en Informática.\n\nLo indicado a continuación aplica al puesto de soporte.\nPara acreditar el requisito de estudiante se exige un título obtenido.`, false],
    [`La búsqueda actual es para soporte. ${cursada126}\nLo indicado a continuación aplica al puesto de pasantía.\n\nPara acreditar el requisito de estudiante se exige un título obtenido.`, true],
    [`${cursada126}\n\nReproducimos a continuación el texto eliminado. Para acreditar el requisito de estudiante se exige un título obtenido. Fin del texto eliminado.`, true],
    [`${cursada126}\nSe requiere ser estudiante de Licenciatura en Informática.\n\nEnviá tu postulación hasta el viernes.\n\nLa condición de estudiante ya no es obligatoria.`, true],
    [`${cursada126} Se requiere ser estudiante de Licenciatura en Informática. La condición de estudiante ya no es obligatoria.`, true],
    [`La búsqueda actual es para soporte. ${cursada126} Lo indicado a continuación aplica al puesto de pasantía. ${cursada126} La condición de estudiante ya no es obligatoria.`, true],
    [`La búsqueda actual es para soporte. ${cursada126}\nLo indicado a continuación aplica al puesto de pasantía.\n\nLo indicado a continuación aplica al puesto de soporte.\n${cursada126} La condición de estudiante ya no es obligatoria.`, false],
    [`Lo que sigue corresponde a una vacante anterior.\nReproducimos a continuación el texto anterior.\nFin del texto anterior.\n\nLa búsqueda actual es para soporte.\n${cursada126}\n\nFin de la vacante anterior.`, false],
    [`Reproducimos a continuación el texto eliminado.\n${titulo126}\nFin del texto eliminado.\n\nEsta sección anterior era sólo una referencia.\nLa búsqueda actual es para soporte.\n${cursada126}`, true],
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nPara acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido.`, false],
    [`${cursada126}\nSe requiere ser estudiante de Licenciatura en Informática.\n\nEnviá tu postulación hasta el viernes.\n\nPara acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido.`, false],
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nLa condición de estudiante de ${carrera126} ya no es obligatoria.`, false],
    [`${cursada126}\nSe requiere ser estudiante de Licenciatura en Informática.\n\nEnviá tu postulación hasta el viernes.\n\nLa condición de estudiante de ${carrera126} ya no es obligatoria.`, false],
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nPara acreditar el requisito de estudiante de la ${carrera126}, se exige un título obtenido.`, false],
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nYa no se exige el requisito de estudiante de ${carrera126}.`, false],
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nEl requisito de estudiante de ${carrera126} ya no se exige.`, false],
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nPara acreditar el requisito de estudiante de Licenciatura en Informática se exige un título obtenido.`, true],
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nLa condición de estudiante de Licenciatura en Informática ya no es obligatoria.`, true],
    [`${cursada126}\nSe requiere ser estudiante de Licenciatura en Informática.\n\nEnviá tu postulación hasta el viernes.\n\nPara acreditar el requisito de estudiante de Licenciatura en Informática se exige un título obtenido.`, true],
    [`${cursada126}\nSe requiere ser estudiante de Licenciatura en Informática.\n\nEnviá tu postulación hasta el viernes.\n\nLa condición de estudiante de Licenciatura en Informática ya no es obligatoria.`, true],
    [`${cursada126} La condición de estudiante de Licenciatura en Informática ya no es obligatoria.`, true],
    ...['pasantía', 'soporte'].flatMap(puesto => [
        `Para acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido únicamente para el puesto de ${puesto}.`,
        `La condición de estudiante de ${carrera126} ya no es obligatoria para el puesto de ${puesto}.`,
    ].map(aclaracion => [`La búsqueda actual es para soporte.\n\n${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\n${aclaracion}`, puesto !== 'soporte'])),
    [`La búsqueda actual es para soporte. ${cursada126}\nLo indicado a continuación aplica al puesto de pasantía.\n\nPara acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido.`, true],
    [`${cursada126}\n\nReproducimos a continuación el texto eliminado. Para acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido. Fin del texto eliminado.`, true],
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nPara acreditar el requisito de estudiante de ${carrera126} se exige ser estudiante de ${carrera126}.`, true],
    [`${cursada126}\nSe requiere ser estudiante de Licenciatura en Informática.\n\nEnviá tu postulación hasta el viernes.\n\nPara acreditar el requisito de estudiante de ${carrera126} se exige ser estudiante de ${carrera126}.`, true],
    ...['para esta vacante', 'en esta vacante', 'para este puesto', 'en este puesto'].map(alcance =>
        [`La búsqueda actual es para soporte. ${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nYa no se exige el requisito de estudiante de ${carrera126} ${alcance}.`, false]),
    [`${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nYa no se exige el requisito de estudiante de ${carrera126} para esta vacante.`, false],
    [`La búsqueda actual es para soporte. ${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nPara acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido en esta vacante.`, false],
    [`La búsqueda actual es para soporte. ${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nLa condición de estudiante de ${carrera126} ya no es obligatoria en esta vacante.`, false],
    [`La búsqueda actual es para soporte. ${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nYa no se exige el requisito de estudiante para la ${carrera126} en esta vacante.`, false],
    [`La búsqueda actual es para soporte. ${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nLa condición de estudiante de ${carrera126} en esta vacante ya no es obligatoria.`, false],
    ...['pasantía', 'soporte'].map(puesto =>
        [`La búsqueda actual es para soporte. ${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nYa no se exige el requisito de estudiante de ${carrera126} para el puesto de ${puesto}.`, puesto !== 'soporte']),
    [`La búsqueda actual es para soporte. ${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nYa no se exige el requisito de estudiante de ${carrera126} en el puesto de pasantía.`, true],
    [`La búsqueda actual es para soporte. ${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nYa no se exige el requisito de estudiante de ${carrera126} para otra vacante.`, true],
    [`La búsqueda actual es para soporte. ${cursada126}\n\nEnviá tu postulación hasta el viernes.\n\nPara acreditar el requisito de estudiante de ${carrera126} se exige ser estudiante de ${carrera126} en esta vacante.`, true],
    [`La búsqueda actual es para soporte. ${cursada126}\nLo indicado a continuación aplica al puesto de pasantía.\n\nYa no se exige el requisito de estudiante de ${carrera126} para esta vacante.`, true],
    [`Para acreditar el requisito de estudiante se exige un título obtenido.\n\n${cursada126}`, false],
    [`Para acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido.\n\n${cursada126}`, false],
    [`Para acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido.\n\n${cursada126}\nSe requiere ser estudiante de Licenciatura en Informática.`, false],
    [`Para acreditar el requisito de estudiante se exige un título obtenido.\n\n${cursada126}\nSe requiere ser estudiante de Licenciatura en Informática.`, false],
    [`La condición de estudiante ya no es obligatoria.\n\n${cursada126}`, false],
    [`Ya no se exige el requisito de estudiante de ${carrera126} para esta vacante.\n\n${cursada126}`, false],
    [`Para acreditar el requisito de estudiante de Licenciatura en Informática se exige un título obtenido.\n\n${cursada126}`, true],
    [`La búsqueda actual es para soporte.\nPara acreditar el requisito de estudiante se exige un título obtenido únicamente para el puesto de pasantía.\n\n${cursada126}`, true],
    [`Para acreditar el requisito de estudiante se exige un título obtenido únicamente para el puesto de pasantía.\n\nLa búsqueda actual es para soporte.\n${cursada126}`, true],
    [`La búsqueda actual es para soporte.\nLo indicado a continuación aplica al puesto de pasantía.\nPara acreditar el requisito de estudiante se exige un título obtenido.\n\nLo indicado a continuación aplica al puesto de soporte.\n${cursada126}`, true],
    [`Para acreditar el requisito de estudiante de ${carrera126} se exige ser estudiante de ${carrera126}.\n\n${cursada126}`, true],
    [`Sólo para el equipo de Datos:\nPara acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido.\n\nLa búsqueda actual es para soporte.\n${cursada126}`, true],
    [`Sólo para el equipo de Datos:\nYa no se exige el requisito de estudiante de ${carrera126}.\n\nLa búsqueda actual es para soporte.\n${cursada126}`, true],
    [`Exclusivo para el equipo de Datos:\nPara acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido.\n\nLa búsqueda actual es para soporte.\n${cursada126}`, true],
    [`La búsqueda actual es para soporte.\n${cursada126}\n\nSólo para el equipo de Datos:\nPara acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido.`, true],
    [`La búsqueda actual es para soporte.\n${cursada126}\n\nSólo para el equipo de Soporte:\nPara acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido.`, false],
    [`Para acreditar el requisito de estudiante de ${carrera126} se exige un título obtenido.\n\nLa búsqueda actual es para soporte.\n${cursada126}`, false],
])('reauditoría #127: conserva el contexto académico al evaluar y releer %s', async (descripcion, vigente) => {
    const { resultado, avisoSintetico, explicacion } = await evaluarCasoAcademico126(
        null, estudiante126, perfilEstudiante126, perfilEstudiante126, { descripcion });
    expect(registros.size).toBe(1);
    const antes = structuredClone([...registros]);
    pool.query.mockClear();
    await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, fila)).resolves.toEqual(resultado);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls.map(([sql]) => sql.trim())).toEqual([expect.stringMatching(/^SELECT resultado\b/)]);
    expect([...registros]).toEqual(antes);
    expect(resultado).toMatchObject({ match: true, porcentaje: 80, explicacion: {
        cumplidos: vigente ? explicacion.cumplidos : [], no_cumplidos: [], exclusiones: [],
        por_confirmar: vigente ? [] : [expect.objectContaining({ tipo: 'obligatorio', requisito: estudiante126 })],
    } });
    expect(resultado.pendiente === true).toBe(!vigente);
    expect(resultado.error).toBeUndefined();
});

test.each([
    ['egreso deseable de otra carrera en el mismo renglón',
        `${titulo126} Para Diseño Gráfico, el egreso es deseable. ${cursada126}`, estudiante126, ['egreso de licenciatura en sistemas']],
    ['egreso deseable de otra carrera en renglón separado',
        `${titulo126}\nPara Diseño Gráfico, el egreso es deseable.\n${cursada126}`, estudiante126, ['egreso de licenciatura en sistemas']],
    ['egreso deseable con referencia local inequívoca',
        `${titulo126} ${cursada126} El egreso es deseable.`, estudiante126, []],
    ['egreso deseable con carrera explícita',
        `${titulo126} El egreso de ${carrera126} es deseable. ${cursada126}`, estudiante126, []],
    ['egreso deseable sin carrera inequívoca',
        `${titulo126} Requisito obligatorio: Egreso de Licenciatura en Diseño. El egreso es deseable. ${cursada126}`,
        estudiante126, ['egreso de licenciatura en sistemas']],
    ['referencia genérica también puede aludir al egreso deseable de otra carrera',
        `${titulo126} Para Diseño Gráfico, el egreso es deseable. El egreso es deseable. ${cursada126}`,
        estudiante126, ['egreso de licenciatura en sistemas']],
    ['viñeta que califica la cursada',
        `Requisitos obligatorios:\n- ${estudiante126}.\n- Debe tener el título obtenido al momento de ingresar.`, null, [estudiante126]],
    ['viñeta con un requisito independiente',
        `Requisitos obligatorios:\n- ${estudiante126}.\n- TypeScript.`, estudiante126, []],
    ['plazo propio de postulación', `${cursada126} Enviá tu postulación hasta el viernes.`, estudiante126, []],
    ['encabezado independiente de postulación', `${cursada126} Postulación: enviá tu CV.`, estudiante126, []],
    ['formulario de postulación separado del requisito',
        `${cursada126}\nPostulación: completá el formulario en el portal.`, estudiante126, []],
    ['texto para otra vacante',
        `La búsqueda actual es para soporte. Lo indicado a continuación aplica al puesto de pasantía. ${cursada126}`, null, [estudiante126]],
    ['alcance explícito de la misma vacante',
        `La búsqueda actual es para soporte. Lo indicado a continuación aplica al puesto de soporte. ${cursada126}`, estudiante126, []],
    ['selector de vuelta a la vacante vigente al empezar otro bloque',
        `La búsqueda actual es para soporte.\nLo indicado a continuación aplica al puesto de pasantía.\n${titulo126}\n\nLo indicado a continuación aplica al puesto de soporte.\n${cursada126}\nEnviá tu postulación hasta el lunes.`, estudiante126, []],
    ['un selector de vacante dentro de texto histórico no vuelve vigente el texto',
        `La búsqueda actual es para soporte.\nReproducimos a continuación el texto eliminado.\nLo indicado a continuación aplica al puesto de pasantía.\n${titulo126}\n\nLo indicado a continuación aplica al puesto de soporte.\n${cursada126}\nEnviá tu postulación hasta el lunes.`, null, [estudiante126]],
    ['egreso deseable explícito pero de otra vacante',
        `La búsqueda actual es para soporte. ${titulo126} ${cursada126} Lo indicado a continuación aplica al puesto de pasantía. El egreso de ${carrera126} es deseable.`,
        estudiante126, ['egreso de licenciatura en sistemas']],
    ['bloque citado aunque nombre una vacante actual',
        `~~~\n\nLa búsqueda actual es para soporte. ${cursada126}\n\n~~~`, null, [estudiante126]],
    ['F1: la misma cabecera no cierra el texto eliminado',
        `La búsqueda actual es para soporte.\nReproducimos a continuación el texto eliminado.\n\nLa búsqueda actual es para soporte.\n${cursada126}`,
        null, [estudiante126]],
    ['F1: una primera cabecera dentro del texto eliminado tampoco lo vuelve vigente',
        `Reproducimos a continuación el texto eliminado.\n\nLa búsqueda actual es para soporte.\n${cursada126}`,
        null, [estudiante126]],
    ['F2: el párrafo de presentación no condiciona la cursada literal',
        `Buscamos una persona para el equipo de desarrollo.\n\n${cursada126}`, estudiante126, []],
    ['F2: la presentación independiente no condiciona la cursada con cabecera de vacante',
        `Buscamos una persona para el equipo de desarrollo.\n\nLa búsqueda actual es para soporte.\n${cursada126}`, estudiante126, []],
    ['F3: el deseable de pasantía no respalda la cursada para soporte',
        `La búsqueda actual es para soporte.\n${titulo126}\nLo indicado a continuación aplica al puesto de pasantía.\nSe valora ser ${estudiante126.toLowerCase()}.`,
        null, ['egreso de licenciatura en sistemas'], 'deseable'],
    ['F3 control: el deseable de soporte se conserva y su título sigue pendiente',
        `La búsqueda actual es para soporte.\n${titulo126}\nLo indicado a continuación aplica al puesto de soporte.\nSe valora ser ${estudiante126.toLowerCase()}.`,
        estudiante126, ['egreso de licenciatura en sistemas'], 'deseable'],
    ['F3 preservación: la cursada en una lista de deseables pertenece a la vacante vigente',
        `${titulo126}\n\nDeseables:\n- ${estudiante126}.`, estudiante126, ['egreso de licenciatura en sistemas'], 'deseable'],
    ['F3 preservación: una frase declara la cursada como deseable en la vacante vigente',
        `${titulo126} ${estudiante126} es deseable.`, estudiante126, ['egreso de licenciatura en sistemas'], 'deseable'],
    ['un título condicionante de otra vacante no elimina la cursada deseable vigente',
        `La búsqueda actual es para soporte. ${titulo126} ${estudiante126} es deseable.\n\nEnviá tu postulación hasta el viernes.\n\nPara acreditar el requisito de estudiante se exige un título obtenido únicamente para el puesto de pasantía.`,
        estudiante126, ['egreso de licenciatura en sistemas'], 'deseable'],
    ['retirar la obligación no borra un deseable explícito de la misma carrera',
        `${cursada126} La condición de estudiante ya no es obligatoria. Se valora ser estudiante de ${carrera126}. ${titulo126}`,
        estudiante126, ['egreso de licenciatura en sistemas'], 'deseable'],
    ['un texto que confirma que basta la cursada no elimina el deseable vigente',
        `${titulo126} ${estudiante126} es deseable.\n\nPara cumplir esta condición basta con estar cursando la carrera.`,
        estudiante126, ['egreso de licenciatura en sistemas'], 'deseable'],
    ['F3 control: una lista de deseables de otra vacante no respalda la cursada',
        `La búsqueda actual es para soporte.\n${titulo126}\nLo indicado a continuación aplica al puesto de pasantía.\n\nDeseables:\n- ${estudiante126}.`,
        null, ['egreso de licenciatura en sistemas'], 'deseable'],
    ['un punto y un párrafo nuevo no separan la continuación «con título obtenido»',
        `${cursada126}\n\ncon título obtenido al momento de ingresar.`, null, [estudiante126]],
    ['una obligación de presentar el título también califica la cursada',
        `${cursada126}\n\nDebe presentar el título obtenido al momento de ingresar.`, null, [estudiante126]],
    ['la continuación no condiciona el requisito separado de otra carrera',
        `Requisito obligatorio: Estudiante de Licenciatura en Informática.\n\ncon título obtenido al momento de ingresar.\n${cursada126}`,
        estudiante126, []],
    ['un párrafo nuevo no separa un encabezado de alcance abierto',
        `Sólo para el equipo de Datos:\n\n${cursada126}`, null, [estudiante126]],
    ['un párrafo nuevo no cierra el alcance de otra vacante',
        `La búsqueda actual es para soporte.\nLo indicado a continuación aplica al puesto de pasantía.\n\n${cursada126}`,
        null, [estudiante126]],
    ['texto anterior reproducido sólo como referencia',
        `Dejamos sin efecto la condición de estudiante de la versión previa. La reproducimos debajo únicamente como referencia. ${cursada126}`,
        null, [estudiante126]],
    ['vacante vigente y postulación independientes',
        `La búsqueda actual es para soporte.\n${cursada126}\nEnviá tu postulación hasta el viernes.`, estudiante126, []],
    ['instrucción de postulación con condición académica',
        `${cursada126} Enviá tu postulación hasta el viernes si ya tenés el título.`, null, [estudiante126]],
    ['contexto impreciso no permite ignorar el título y aprobar como supuesto deseable',
        `${titulo126} Se ofrecen horarios a convenir.`, null, ['egreso de licenciatura en sistemas'], 'deseable'],
    ['la carrera con nombre propio no deja de ser obligatoria si es una exigencia separada',
        'Requisito obligatorio: Diseño Gráfico. Requisito obligatorio: Estudiante de Diseño Gráfico.',
        'Estudiante de Diseño Gráfico', ['diseno grafico']],
    ['título obligatorio con artículo se vincula con la cursada sin artículo',
        `${cursada126} Requisito obligatorio: Título de la ${carrera126}.`,
        estudiante126, ['titulo de la licenciatura en sistemas']],
    ['título obligatorio con artículo antes de la cursada también queda pendiente',
        `Requisito obligatorio: Título de la ${carrera126}. ${cursada126}`,
        estudiante126, ['titulo de la licenciatura en sistemas']],
    ['egreso obligatorio con artículo queda pendiente junto a la cursada',
        `${cursada126} Requisito obligatorio: Egreso de la ${carrera126}.`,
        estudiante126, ['egreso de la licenciatura en sistemas']],
    ['título obligatorio sin prefijo con artículo queda pendiente junto a la cursada',
        `${cursada126} Requisito obligatorio: La ${carrera126}.`,
        estudiante126, ['la licenciatura en sistemas']],
    ['título deseable con artículo anula el título obligatorio con artículo de la misma carrera',
        `Requisito obligatorio: Título de la ${carrera126}. El título de la ${carrera126} es deseable. ${cursada126}`,
        estudiante126, []],
    ['título obligatorio con artículo de otra carrera no bloquea la cursada vigente',
        `${cursada126} Requisito obligatorio: Título de la Licenciatura en Informática.`,
        estudiante126, []],
])('alcance académico #126: %s', async (_caso, descripcion, cumplido, pendientes, tipo = 'obligatorio') => {
    const requisito = cumplido || estudiante126;
    const perfil = `Soy ${requisito.replace(/^Estudiante/, 'estudiante')}.`;
    const caso = await evaluarCasoAcademico126(null, requisito, perfil, perfil, { descripcion, tipo });
    const { resultado, avisoSintetico, explicacion } = caso;
    expect(resultado).toMatchObject({ match: true, porcentaje: 80,
        explicacion: { cumplidos: cumplido ? explicacion.cumplidos : [], no_cumplidos: [], exclusiones: [],
            por_confirmar: pendientes.map(requisito => expect.objectContaining({ requisito, tipo: 'obligatorio' })) } });
    expect(resultado.pendiente === true).toBe(pendientes.length > 0);
    expect(resultado.error).toBeUndefined();
    const consultas = pool.query.mock.calls.length;
    await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, fila)).resolves.toEqual(resultado);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    const relectura = pool.query.mock.calls.slice(consultas);
    expect(relectura.length).toBeGreaterThan(0);
    expect(relectura.every(([sql]) => sql.includes('SELECT resultado'))).toBe(true);
});

test('reauditoría #127: no duplica el título obligatorio ya informado con otra forma de artículo y conserva su cita', async () => {
    const avisoSintetico = Object.freeze({ id: 126, titulo: 'Desarrollo TypeScript Junior',
        descripcion: `Desarrollo con TypeScript. ${cursada126} Requisito obligatorio: Título de la ${carrera126}.`,
        modalidad: 'remoto', descripcion_completitud: 'completa' });
    fila = Object.freeze({ stack_tecnologico: Object.freeze(['TypeScript']), perfil_profesional: perfilEstudiante126,
        zonas_preferidas: Object.freeze([]) });
    const cumplido = { requisito: estudiante126, tipo: 'obligatorio', evidencia_oferta: estudiante126,
        evidencia_perfil: perfilEstudiante126, explicacion: 'Coincidencia declarada.' };
    const pendienteTitulo = { requisito: `Título de ${carrera126}`, tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`, evidencia_perfil: '', explicacion: 'Falta acreditar el título.' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 80,
        razon: 'Falta confirmar el título.',
        explicacion: { cumplidos: [cumplido], no_cumplidos: [], por_confirmar: [pendienteTitulo], exclusiones: [] } }));
    const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, fila);
    expect(resultado).toMatchObject({ match: true, porcentaje: 80, pendiente: true,
        explicacion: { cumplidos: [cumplido], no_cumplidos: [], exclusiones: [] } });
    expect(resultado.error).toBeUndefined();
    expect(resultado.explicacion.por_confirmar).toHaveLength(1);
    expect(resultado.explicacion.por_confirmar[0]).toMatchObject({
        requisito: `Título de ${carrera126}`, tipo: 'obligatorio', evidencia_oferta: `Título de la ${carrera126}`,
    });
    const antes = structuredClone([...registros]);
    const consultas = pool.query.mock.calls.length;
    await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, fila)).resolves.toEqual(resultado);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect([...registros]).toEqual(antes);
    expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
        .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);
});

describe('#131: el título ajeno no oculta un obligatorio propio al escribir o leer caché', () => {
    const tituloAjeno = `Título de ${carrera126}`;
    const tituloPropio = `Título de la ${carrera126}`;
    const tituloCanonico = `titulo de la ${carrera126.toLowerCase()}`;
    const textoAjeno = `Requisito obligatorio: ${tituloAjeno}.`;
    const citas = [
        ['blockquote', `<blockquote>${textoAjeno}</blockquote>`],
        ['q', `<q>${textoAjeno}</q>`],
        ['comillas', `«${textoAjeno}»`],
        ['Markdown', `> ${textoAjeno}`],
    ];

    test.each([
        ...citas.flatMap(([formato, cita]) => ['por_confirmar', 'cumplidos', 'no_cumplidos'].map(grupo => [formato, grupo, cita, true])),
        ['sin cita', null, '', true],
        ['sólo ajeno', 'por_confirmar', citas[0][1], false],
    ])('%s / %s: paridad entre respuesta nueva, fila exacta y reset', async (_formato, grupo, cita, exigeTitulo) => {
        const descripcion = ['Desarrollo con TypeScript.', cursada126,
            exigeTitulo && `Requisito obligatorio: ${tituloPropio}.`, cita].filter(Boolean).join('\n\n');
        const entrada = { ...oferta, descripcion, descripcion_completitud: 'completa' };
        fila = { ...fila, perfil_profesional: perfilEstudiante126 };
        const cumplido = { requisito: estudiante126, tipo: 'obligatorio', evidencia_oferta: estudiante126,
            evidencia_perfil: perfilEstudiante126, explicacion: 'Condición de estudiante acreditada.' };
        const explicacion = { cumplidos: [cumplido], no_cumplidos: [], por_confirmar: [], exclusiones: [] };
        if (grupo) explicacion[grupo].push({ requisito: tituloAjeno, tipo: 'obligatorio', evidencia_oferta: tituloAjeno,
            evidencia_perfil: '', explicacion: 'Se debe confirmar el título.' });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 91,
            razon: 'Afinidad con la oferta.', explicacion }));

        const estado = exigeTitulo ? 'pendiente' : 'aprobada';
        const duda = exigeTitulo ? [expect.objectContaining({ requisito: tituloCanonico, tipo: 'obligatorio',
            evidencia_oferta: `Requisito obligatorio: ${tituloPropio}`, evidencia_perfil: '' })] : [];
        let primeraFila;
        let primeraEscritura;
        for (const ruta of ['respuesta nueva', 'caché', 'reset']) {
            jest.clearAllMocks();
            ofertas.obtenerOfertasPendientes.mockResolvedValue([ruta === 'reset'
                ? { ...entrada, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' } : { ...entrada }]);
            simularPersistencia131();
            expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 1, aprobadas: Number(!exigeTitulo),
                por_confirmar: Number(exigeTitulo), rechazadas: 0, errores: 0, detalle: [{ estado, error: false }] });
            expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ruta === 'caché' ? 0 : 1);
            expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
            const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
            expect(guardada.slice(0, 5)).toEqual([entrada.id, estado, exigeTitulo
                ? `Pendiente de confirmación: ${tituloCanonico}. Afinidad técnica estimada: 91%.`
                : 'Afinidad con la oferta.', 91, null]);
            expect(guardada[7]).toMatchObject({ cumplidos: [cumplido], no_cumplidos: [], exclusiones: [], por_confirmar: duda });
            expect(guardada[7].por_confirmar).toHaveLength(duda.length);
            const lecturas = pool.query.mock.calls.filter(([sql]) => sql.includes('SELECT resultado')).map(([, clave]) => clave);
            const escrituras = pool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO evaluaciones_cache'));
            expect(escrituras).toHaveLength(ruta === 'caché' ? 0 : 1);
            expect(registros.size).toBe(1);
            if (ruta === 'respuesta nueva') {
                primeraFila = guardada;
                primeraEscritura = structuredClone([...registros]);
            }
            expect(guardada).toEqual(primeraFila);
            expect([...registros]).toEqual(primeraEscritura);
            expect(lecturas).toEqual(ruta === 'reset' ? [] : [JSON.parse(primeraEscritura[0][0])]);
        }
    });
});

test.each(['Título', 'Egreso'])('reauditoría #127: no acredita un %s de otra carrera más larga por equivalencia de artículo', async rotulo => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const citaLarga = `${rotulo} de la ${carrera126} de Información`;
    const avisoSintetico = Object.freeze({ id: 126, titulo: 'Desarrollo TypeScript Junior',
        descripcion: `Desarrollo con TypeScript. Requisito obligatorio: ${citaLarga}.`,
        modalidad: 'remoto', descripcion_completitud: 'completa' });
    fila = Object.freeze({ stack_tecnologico: Object.freeze(['TypeScript']), perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([]) });
    const cumplido = { requisito: `Título de ${carrera126}`, tipo: 'obligatorio', evidencia_oferta: citaLarga,
        evidencia_perfil: perfilTitulo, explicacion: 'Coincidencia declarada.' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 80,
        razon: 'Titulación declarada.',
        explicacion: { cumplidos: [cumplido], no_cumplidos: [], por_confirmar: [], exclusiones: [] } }));
    const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, fila);
    expect(resultado).toMatchObject({ match: true, porcentaje: 80, pendiente: true,
        explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [],
            por_confirmar: [expect.objectContaining({ requisito: `Título de ${carrera126}`, tipo: 'obligatorio' })] } });
    expect(resultado.error).toBeUndefined();
    const antes = structuredClone([...registros]);
    const consultas = pool.query.mock.calls.length;
    await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, fila)).resolves.toEqual(resultado);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect([...registros]).toEqual(antes);
    expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
        .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);
});

test('reauditoría #127: acredita el título de la misma carrera cuando sólo difiere el artículo', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const citaArticulo = `Título de la ${carrera126}`;
    const avisoSintetico = Object.freeze({ id: 126, titulo: 'Desarrollo TypeScript Junior',
        descripcion: `Desarrollo con TypeScript. Requisito obligatorio: ${citaArticulo}.`,
        modalidad: 'remoto', descripcion_completitud: 'completa' });
    fila = Object.freeze({ stack_tecnologico: Object.freeze(['TypeScript']), perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([]) });
    const cumplido = { requisito: `Título de ${carrera126}`, tipo: 'obligatorio', evidencia_oferta: citaArticulo,
        evidencia_perfil: perfilTitulo, explicacion: 'Título confirmado.' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: { cumplidos: [cumplido], no_cumplidos: [], por_confirmar: [], exclusiones: [] } }));
    const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, fila);
    expect(resultado).toMatchObject({ match: true, porcentaje: 80,
        explicacion: { cumplidos: [cumplido], no_cumplidos: [], por_confirmar: [], exclusiones: [] } });
    expect(resultado.pendiente).not.toBe(true);
    expect(resultado.error).toBeUndefined();
    const antes = structuredClone([...registros]);
    const consultas = pool.query.mock.calls.length;
    await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, fila)).resolves.toEqual(resultado);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect([...registros]).toEqual(antes);
    expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
        .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);
});

test('reauditoría #127: no acredita un título mencionado sólo en un bloque eliminado o de otro equipo', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const carreraMayor = `${carrera126} de Información`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplidoFalso = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const variantes = [
        `Desarrollo con TypeScript. Requisito obligatorio: Título de la ${carreraMayor}.\nReproducimos a continuación el texto eliminado de una publicación previa:\nRequisito obligatorio: Título de la ${carrera126}.`,
        `Desarrollo con TypeScript. Requisito obligatorio: Título de la ${carreraMayor}.\nSólo para el equipo de Datos:\nRequisito obligatorio: Título de la ${carrera126}.`
    ];

    for (const descripcion of variantes) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        const payloadFalso = {
            match: true,
            porcentaje: 80,
            razon: 'Titulación confirmada.',
            explicacion: {
                cumplidos: [cumplidoFalso],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        };
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payloadFalso));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [expect.objectContaining({
                    requisito: `Título de ${carrera126}`,
                    tipo: 'obligatorio',
                    evidencia_oferta: '',
                    evidencia_perfil: ''
                })],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payloadFalso.razon;
            entry.explicacion = structuredClone(payloadFalso.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }
});

test('reauditoría #127: acredita el título con artículo inicial obligatorio o alcance explícito a esta vacante', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const variantes = [
        {
            descripcion: `Desarrollo con TypeScript. El título de la ${carrera126} es obligatorio.`,
            evidenciaOferta: `El título de la ${carrera126} es obligatorio.`
        },
        {
            descripcion: `Desarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126} para esta vacante.`,
            evidenciaOferta: `Título de la ${carrera126}`
        }
    ];

    for (const { descripcion, evidenciaOferta } of variantes) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        const cumplido = {
            requisito: `Título de ${carrera126}`,
            tipo: 'obligatorio',
            evidencia_oferta: evidenciaOferta,
            evidencia_perfil: perfilTitulo,
            explicacion: 'Título confirmado.'
        };
        const payload = {
            match: true,
            porcentaje: 80,
            razon: 'Titulación confirmada.',
            explicacion: {
                cumplidos: [cumplido],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        };
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).not.toBe(true);
        expect(resultado.error).toBeUndefined();
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [cumplido],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }
});

test('reauditoría #127 (6186f3c): F1 exige título pendiente ante ambos órdenes de para esta vacante y respeta otro puesto o deseable', async () => {
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilEstudiante126,
        zonas_preferidas: Object.freeze([])
    });
    const cumplidoCursada = {
        requisito: estudiante126,
        tipo: 'obligatorio',
        evidencia_oferta: estudiante126,
        evidencia_perfil: perfilEstudiante126,
        explicacion: 'Cursada confirmada.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Cursada confirmada.',
        explicacion: {
            cumplidos: [cumplidoCursada],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const descripcionesBloqueo = [
        `Desarrollo con TypeScript. Requisito obligatorio: ${estudiante126}. El título de la ${carrera126} es obligatorio para esta vacante.`,
        `Desarrollo con TypeScript. Requisito obligatorio: ${estudiante126}. El título de la ${carrera126} para esta vacante es obligatorio.`
    ];

    for (const descripcion of descripcionesBloqueo) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [cumplidoCursada],
                no_cumplidos: [],
                por_confirmar: [expect.objectContaining({
                    tipo: 'obligatorio',
                    requisito: expect.stringMatching(/licenciatura en sistemas/i),
                    evidencia_oferta: expect.stringMatching(/\S/)
                })],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }

    const controlesNoBloqueo = [
        `Desarrollo con TypeScript. Requisito obligatorio: ${estudiante126}. El título de la ${carrera126} para la vacante de Datos es obligatorio.`,
        `Desarrollo con TypeScript. Requisito obligatorio: ${estudiante126}. El título de la ${carrera126} es obligatorio para otra vacante.`,
        `Desarrollo con TypeScript. Requisito obligatorio: ${estudiante126}.\nRequisitos deseables:\nTítulo de la ${carrera126}.`,
        `Desarrollo con TypeScript. Requisito obligatorio: ${estudiante126}. El título de la ${carrera126} es deseable.`
    ];
    for (const descripcion of controlesNoBloqueo) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).not.toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [cumplidoCursada],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        });
    }
});

test('reauditoría #127 (6186f3c): F2 preserva títulos bajo encabezado simple y con citas en párrafo aparte sin aceptar citas o bloques no vigentes', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const variantesPositivas = [
        `Desarrollo con TypeScript.\nRequisitos obligatorios:\nTítulo de la ${carrera126}.`,
        `Beneficios: acceso al curso «Comunicación efectiva».\n\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.`,
        `Desarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.\n\nBeneficios: acceso al curso «Comunicación efectiva».`
    ];

    for (const descripcion of variantesPositivas) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).not.toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [cumplido],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }

    const controlesNegativos = [
        [`Desarrollo con TypeScript. Requisito obligatorio: «Título de la ${carrera126}».`],
        [`Desarrollo con TypeScript. Cita histórica: «Contexto viejo. Requisito obligatorio: Título de la ${carrera126}. Fin.»`, true],
        [`«\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.\n»`, true],
        [`Beneficios: acceso al curso «Comunicación efectiva».\n\nRequisito obligatorio: Título de la ${carrera126} de Información.\nReproducimos a continuación el texto eliminado:\nRequisitos obligatorios:\nTítulo de la ${carrera126}.\nFin del texto eliminado.`],
        [`Beneficios: acceso al curso «Comunicación efectiva».\n\nRequisito obligatorio: Título de la ${carrera126} de Información.\nSólo para el equipo de Datos:\nRequisitos obligatorios:\nTítulo de la ${carrera126}.`],
    ];

    for (const [descripcion, soloAjeno] of controlesNegativos) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [expect.objectContaining(soloAjeno ? dudaOfertaSinRespaldo : {
                    requisito: `Título de ${carrera126}`,
                    tipo: 'obligatorio',
                    evidencia_oferta: '',
                    evidencia_perfil: ''
                })],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }
});

test('reauditoría #127 (9efb6f2): F1 no acredita títulos dentro de citas con comillas simples y distingue apóstrofos internos', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const requisitoActivo = `Requisito obligatorio: Título de la ${carrera126} de Información.`;
    const citaCurva = `Ejemplo no vigente: ‘La vacante anterior se cerró. Requisito obligatorio: Título de la ${carrera126}. El texto era sólo ilustrativo’.`;
    const citaRecta = `Ejemplo no vigente: 'La vacante anterior se cerró. Requisito obligatorio: Título de la ${carrera126}. El texto era sólo ilustrativo'.`;
    const citaRectaPuntoDentro = `Ejemplo no vigente: 'La vacante anterior se cerró. Requisito obligatorio: Título de la ${carrera126}. El texto era sólo ilustrativo.'`;
    const negativos = [
        [`${citaCurva}\n\n${requisitoActivo}`],
        [`${requisitoActivo}\n\n${citaCurva}`],
        [`${citaRecta}\n\n${requisitoActivo}`],
        [`${requisitoActivo}\n\n${citaRectaPuntoDentro}`],
        [`‘\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.\n’`, true],
        [`'\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.\n'`, true],
    ];

    for (const [descripcion, soloAjeno] of negativos) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [expect.objectContaining(soloAjeno ? dudaOfertaSinRespaldo : {
                    requisito: `Título de ${carrera126}`,
                    tipo: 'obligatorio',
                    evidencia_oferta: '',
                    evidencia_perfil: ''
                })],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }

    const positivosConApostrofo = [
        `Beneficios: it's remote and supports developers' growth.\n\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.`,
        `Beneficios: it’s remote and supports developers’ growth.\n\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.`
    ];
    for (const descripcion of positivosConApostrofo) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).not.toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [cumplido],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);
    }
});

test('reauditoría #127 (01c8061): F1 preserva citas simples ante posesivos plurales interiores y permite posesivos o citas ajenas', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const requisitoActivo = `Requisito obligatorio: Título de la ${carrera126} de Información.`;
    const citaCurva = `Ejemplo no vigente: ‘The developers’ handbook was archived. Requisito obligatorio: Título de la ${carrera126}. El texto era sólo ilustrativo’.`;
    const citaRecta = `Ejemplo no vigente: 'The developers' handbook was archived. Requisito obligatorio: Título de la ${carrera126}. El texto era sólo ilustrativo'.`;
    const citaRectaPuntoDentro = `Ejemplo no vigente: 'The developers' handbook was archived. Requisito obligatorio: Título de la ${carrera126}. El texto era sólo ilustrativo.'`;
    const negativos = [
        `${citaCurva}\n\n${requisitoActivo}`,
        `${requisitoActivo}\n\n${citaCurva}`,
        `${citaRecta}\n\n${requisitoActivo}`,
        `${requisitoActivo}\n\n${citaRecta}`,
        `${citaRectaPuntoDentro}\n\n${requisitoActivo}`
    ];

    for (const descripcion of negativos) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [expect.objectContaining({
                    requisito: `Título de ${carrera126}`,
                    tipo: 'obligatorio',
                    evidencia_oferta: '',
                    evidencia_perfil: ''
                })],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }

    const positivos = [
        `The developers’ handbook was archived.\n\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.`,
        `The developers' handbook was archived. Requisito obligatorio: Título de la ${carrera126}.`,
        `Beneficios: acceso al curso ‘The developers’ handbook’.\n\nRequisito obligatorio: Título de la ${carrera126}.`,
        `Acceso 'gratis'. Requisito obligatorio: Título de la ${carrera126}. Consult developers' docs.`
    ];
    for (const descripcion of positivos) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).not.toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [cumplido],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);
    }
});

test('reauditoría #127 (a16c8f0): F1 preserva citas simples ante posesivo plural seguido de coma', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const requisitoActivo = `Requisito obligatorio: Título de la ${carrera126} de Información.`;
    const citaCurvaComa = `Ejemplo no vigente: ‘This handbook was the developers’, but it was archived. Requisito obligatorio: Título de la ${carrera126}. El texto era sólo ilustrativo’.`;
    const citaRectaComa = `Ejemplo no vigente: 'This handbook was the developers', but it was archived. Requisito obligatorio: Título de la ${carrera126}. El texto era sólo ilustrativo'.`;
    const citaRectaComaPuntoDentro = `Ejemplo no vigente: 'This handbook was the developers', but it was archived. Requisito obligatorio: Título de la ${carrera126}. El texto era sólo ilustrativo.'`;
    const citaCierreEnS = `Ejemplo no vigente: ‘This handbook was the developers’, but it was archived. Requisito obligatorio: Título de la ${carrera126}’.`;
    const negativos = [
        `${citaCurvaComa}\n\n${requisitoActivo}`,
        `${requisitoActivo}\n\n${citaCurvaComa}`,
        `${citaRectaComa}\n\n${requisitoActivo}`,
        `${requisitoActivo}\n\n${citaRectaComa}`,
        `${citaRectaComaPuntoDentro}\n\n${requisitoActivo}`,
        `${citaCierreEnS}\n\n${requisitoActivo}`
    ];

    for (const descripcion of negativos) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [expect.objectContaining({
                    requisito: `Título de ${carrera126}`,
                    tipo: 'obligatorio',
                    evidencia_oferta: '',
                    evidencia_perfil: ''
                })],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }
});

test('reauditoría #127 (a16c8f0): F2 no absorbe requisitos tras cita ajena cerrada ante posesivo plural posterior', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const positivos = [
        `Acceso ‘gratis’ durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers’ docs.`,
        `Acceso 'gratis' durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers' docs.`,
        `Beneficios: ‘Cursos’ y ‘Talleres’. Requisito obligatorio: Título de la ${carrera126}.`
    ];

    for (const descripcion of positivos) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).not.toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [cumplido],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }
});

test('reauditoría #127 (c4d61c1): F1 preserva citas multioración que cierran tras s seguidas de atribución', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const requisitoActivo = `Requisito obligatorio: Título de la ${carrera126} de Información.`;
    const citaCurvaAtrib = `Ejemplo no vigente: ‘This handbook was the developers’, but it was archived. Requisito obligatorio: Título de la ${carrera126}. Esas eran las instrucciones’ como referencia.`;
    const citaRectaAtrib = `Ejemplo no vigente: 'This handbook was the developers', but it was archived. Requisito obligatorio: Título de la ${carrera126}. Esas eran las instrucciones' como referencia.`;
    const citaControlSinS = `Ejemplo no vigente: ‘This handbook was the developers’, but it was archived. Requisito obligatorio: Título de la ${carrera126}. Era información anterior’ como referencia.`;
    const negativos = [
        `${citaCurvaAtrib}\n\n${requisitoActivo}`,
        `${requisitoActivo}\n\n${citaCurvaAtrib}`,
        `${citaRectaAtrib}\n\n${requisitoActivo}`,
        `${requisitoActivo}\n\n${citaRectaAtrib}`,
        `${citaControlSinS}\n\n${requisitoActivo}`
    ];

    for (const descripcion of negativos) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [expect.objectContaining({
                    requisito: `Título de ${carrera126}`,
                    tipo: 'obligatorio',
                    evidencia_oferta: '',
                    evidencia_perfil: ''
                })],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }
});

test('reauditoría #127 (c4d61c1): F2 no cancela requisitos claros ante nueve o más citas balanceadas ajenas', async () => {
    const beneficiosNueve = 'Beneficios: ‘TypeScript’, ‘Node.js’, ‘Angular’, ‘Express’, ‘PostgreSQL’, ‘Git’, ‘Docker’, ‘Jest’, ‘Redis’.';
    const beneficiosOcho = 'Beneficios: ‘TypeScript’, ‘Node.js’, ‘Angular’, ‘Express’, ‘PostgreSQL’, ‘Git’, ‘Docker’, ‘Jest’.';
    const beneficiosNueveRectas = beneficiosNueve.replace(/[‘’]/g, "'");
    const muchasAmbiguas = `Notas: ${Array.from({ length: 12 }, (_, idx) => `'developers'`).join(' ')} y ${Array.from({ length: 10 }, () => `'users'`).join(' ')}.`;
    const escenarios = [
        {
            perfil: perfilEstudiante126,
            requisito: estudiante126,
            evidencia: estudiante126,
            descripcion: `${beneficiosNueve}\n\nRequisito obligatorio: ${estudiante126}.`
        },
        {
            perfil: `Obtuve el título de ${carrera126}.`,
            requisito: `Título de ${carrera126}`,
            evidencia: `Título de la ${carrera126}`,
            descripcion: `${beneficiosNueve}\n\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.`
        },
        {
            perfil: `Obtuve el título de ${carrera126}.`,
            requisito: `Título de ${carrera126}`,
            evidencia: `Título de la ${carrera126}`,
            descripcion: `${beneficiosNueveRectas}\n\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.`
        },
        {
            perfil: `Obtuve el título de ${carrera126}.`,
            requisito: `Título de ${carrera126}`,
            evidencia: `Título de la ${carrera126}`,
            descripcion: `${beneficiosOcho}\n\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.`
        },
        {
            perfil: `Obtuve el título de ${carrera126}.`,
            requisito: `Título de ${carrera126}`,
            evidencia: `Título de la ${carrera126}`,
            descripcion: `${muchasAmbiguas}\n\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.`
        }
    ];

    for (const { perfil, requisito, evidencia, descripcion } of escenarios) {
        jest.clearAllMocks();
        registros.clear();
        const filaLocal = Object.freeze({
            stack_tecnologico: Object.freeze(['TypeScript']),
            perfil_profesional: perfil,
            zonas_preferidas: Object.freeze([])
        });
        fila = filaLocal;
        const cumplido = {
            requisito,
            tipo: 'obligatorio',
            evidencia_oferta: evidencia,
            evidencia_perfil: perfil,
            explicacion: 'Confirmado.'
        };
        const payload = {
            match: true,
            porcentaje: 80,
            razon: 'Confirmado.',
            explicacion: {
                cumplidos: [cumplido],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        };
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).not.toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [cumplido],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }
});

test('reauditoría #127 (43d98ab): F1 preserva citas simples que abren con posesivo plural en minúscula', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const requisitoActivo = `Requisito obligatorio: Título de la ${carrera126} de Información.`;
    const citaCurva = `Ejemplo no vigente: ‘developers’ handbook was archived. Requisito obligatorio: Título de la ${carrera126}. Era sólo para las instrucciones’.`;
    const citaRecta = `Ejemplo no vigente: 'developers' handbook was archived. Requisito obligatorio: Título de la ${carrera126}. Era sólo para las instrucciones'.`;
    const citaRectaPuntoDentro = `Ejemplo no vigente: 'developers' handbook was archived. Requisito obligatorio: Título de la ${carrera126}. Era sólo para las instrucciones.'`;
    const negativos = [
        `${citaCurva}\n\n${requisitoActivo}`,
        `${requisitoActivo}\n\n${citaCurva}`,
        `${citaRecta}\n\n${requisitoActivo}`,
        `${requisitoActivo}\n\n${citaRecta}`,
        `${citaRectaPuntoDentro}\n\n${requisitoActivo}`
    ];

    for (const descripcion of negativos) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [expect.objectContaining({
                    requisito: `Título de ${carrera126}`,
                    tipo: 'obligatorio',
                    evidencia_oferta: '',
                    evidencia_perfil: ''
                })],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }
});

test('reauditoría #127 (43d98ab): F2 preserva citas ajenas de dos palabras antes de posesivo posterior y 256 citas cortas', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const beneficios256 = `Beneficios: ${Array.from({ length: 256 }, (_, idx) => `‘t${idx}’`).join(', ')}.`;
    const positivos = [
        `Acceso ‘cursos gratuitos’ durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers’ docs.`,
        `Acceso 'cursos gratuitos' durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers' docs.`,
        `Acceso ‘cursos gratuitos’ mensuales. Requisito obligatorio: Título de la ${carrera126}. Consult developers’ docs.`,
        `The handbook was the developers’ for years.\n\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.`,
        `${beneficios256}\n\nDesarrollo con TypeScript. Requisito obligatorio: Título de la ${carrera126}.`
    ];

    for (const descripcion of positivos) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).not.toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [cumplido],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }
});

test('reauditoría #127 (7d17ee0): F1 preserva citas multioración con modificador previo a atribución tras s', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const requisitoActivo = `Requisito obligatorio: Título de la ${carrera126} de Información.`;
    const citaExclusivaCurva = `Ejemplo no vigente: ‘This handbook was the developers’, but it was archived. Requisito obligatorio: Título de la ${carrera126}. Esas eran las instrucciones’ exclusivamente como referencia.`;
    const citaExclusivaRecta = `Ejemplo no vigente: 'This handbook was the developers', but it was archived. Requisito obligatorio: Título de la ${carrera126}. Esas eran las instrucciones' exclusivamente como referencia.`;
    const citaTextualCurva = `Ejemplo no vigente: ‘This handbook was the developers’, but it was archived. Requisito obligatorio: Título de la ${carrera126}. Esas eran las instrucciones’ textualmente y como referencia.`;
    const citaTextualRecta = `Ejemplo no vigente: 'This handbook was the developers', but it was archived. Requisito obligatorio: Título de la ${carrera126}. Esas eran las instrucciones' textualmente y como referencia.`;
    const negativos = [
        `${citaExclusivaCurva}\n\n${requisitoActivo}`,
        `${requisitoActivo}\n\n${citaExclusivaCurva}`,
        `${citaExclusivaRecta}\n\n${requisitoActivo}`,
        `${requisitoActivo}\n\n${citaExclusivaRecta}`,
        `${citaTextualCurva}\n\n${requisitoActivo}`,
        `${citaTextualRecta}\n\n${requisitoActivo}`
    ];

    for (const descripcion of negativos) {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        expect(resultado.pendiente).toBe(true);
        expect(resultado).toMatchObject({
            match: true,
            porcentaje: 80,
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [expect.objectContaining({
                    requisito: `Título de ${carrera126}`,
                    tipo: 'obligatorio',
                    evidencia_oferta: '',
                    evidencia_perfil: ''
                })],
                exclusiones: []
            }
        });

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    }
});

test('reauditoría #127 (107cc17): F1 mantiene invariancia ante separadores horizontales tras apóstrofo', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const separadores = [' ', '      ', '        ', '\t   ', '\u00a0'.repeat(8)];
    const requisitoActivo = `Requisito obligatorio: Título de la ${carrera126} de Información.`;
    const negativos = [];
    const positivos = [];

    for (const sep of separadores) {
        const citadoCurva = `Ejemplo no vigente: ‘developers’${sep}handbook was archived. Requisito obligatorio: Título de la ${carrera126}. Era sólo para las instrucciones’.`;
        const citadoRecta = `Ejemplo no vigente: 'developers'${sep}handbook was archived. Requisito obligatorio: Título de la ${carrera126}. Era sólo para las instrucciones'.`;
        negativos.push(`${citadoCurva}\n\n${requisitoActivo}`, `${citadoRecta}\n\n${requisitoActivo}`);
        if (sep.length > 6 || sep.includes('\t') || sep.includes('\u00a0')) {
            negativos.push(`${requisitoActivo}\n\n${citadoCurva}`, `${requisitoActivo}\n\n${citadoRecta}`);
        }
        positivos.push(
            `Acceso ‘cursos gratuitos’ durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers’${sep}docs.`,
            `Acceso 'cursos gratuitos' durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers'${sep}docs.`
        );
    }
    for (const sep of ['        ', '\t\u00a0'.repeat(4)]) {
        negativos.push(
            `Ejemplo no vigente: ‘This handbook was the developers’, but it was archived. Requisito obligatorio: Título de la ${carrera126}. Esas eran las instrucciones’${sep}exclusivamente${sep}como referencia.\n\n${requisitoActivo}`
        );
    }

    const evaluarCaso = async (descripcion, esperaPendiente) => {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        if (esperaPendiente) {
            expect(resultado.pendiente).toBe(true);
            expect(resultado).toMatchObject({
                match: true,
                porcentaje: 80,
                explicacion: {
                    cumplidos: [],
                    no_cumplidos: [],
                    por_confirmar: [expect.objectContaining({
                        requisito: `Título de ${carrera126}`,
                        tipo: 'obligatorio',
                        evidencia_oferta: '',
                        evidencia_perfil: ''
                    })],
                    exclusiones: []
                }
            });
        } else {
            expect(resultado.pendiente).not.toBe(true);
            expect(resultado).toMatchObject({
                match: true,
                porcentaje: 80,
                explicacion: {
                    cumplidos: [cumplido],
                    no_cumplidos: [],
                    por_confirmar: [],
                    exclusiones: []
                }
            });
        }

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    };

    for (const descripcion of negativos) await evaluarCaso(descripcion, true);
    for (const descripcion of positivos) await evaluarCaso(descripcion, false);
});

test('reauditoría #127 (2e5ce47): F1 exige palabra completa en atribución tras posesivo sin confundir compuestos con guion', async () => {
    const perfilTitulo = `Obtuve el título de ${carrera126}.`;
    const filaLocal = Object.freeze({
        stack_tecnologico: Object.freeze(['TypeScript']),
        perfil_profesional: perfilTitulo,
        zonas_preferidas: Object.freeze([])
    });
    const cumplido = {
        requisito: `Título de ${carrera126}`,
        tipo: 'obligatorio',
        evidencia_oferta: `Título de la ${carrera126}`,
        evidencia_perfil: perfilTitulo,
        explicacion: 'Título confirmado.'
    };
    const payload = {
        match: true,
        porcentaje: 80,
        razon: 'Titulación confirmada.',
        explicacion: {
            cumplidos: [cumplido],
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: []
        }
    };
    const requisitoActivo = `Requisito obligatorio: Título de la ${carrera126} de Información.`;
    const positivos = [
        `Acceso ‘cursos gratuitos’ durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers’ in-house docs.`,
        `Acceso 'cursos gratuitos' durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers' in-house docs.`,
        `Acceso ‘cursos gratuitos’ durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers’\u00a0in-house docs.`,
        `Acceso ‘cursos gratuitos’ durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers’ for-profit docs.`,
        `Acceso ‘cursos gratuitos’ durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers’ internal docs.`,
        `Acceso 'cursos gratuitos' durante el primer mes. Requisito obligatorio: Título de la ${carrera126}. Consult developers' internal docs.`,
        `Acceso ‘cursos gratuitos’ durante el primer mes.\n\nRequisito obligatorio: Título de la ${carrera126}.\n\nConsult developers’ in-house docs.`
    ];
    const negativos = [
        `Ejemplo no vigente: ‘This handbook was the developers’, but it was archived. Requisito obligatorio: Título de la ${carrera126}. Esas eran las instrucciones’ in the archive.\n\n${requisitoActivo}`,
        `Ejemplo no vigente: 'This handbook was the developers', but it was archived. Requisito obligatorio: Título de la ${carrera126}. Esas eran las instrucciones' in the archive.\n\n${requisitoActivo}`,
        `Ejemplo no vigente: ‘This handbook was the developers’, but it was archived. Requisito obligatorio: Título de la ${carrera126}. Esas eran las instrucciones’\u00a0exclusivamente in the archive.\n\n${requisitoActivo}`
    ];

    const verificar = async (descripcion, esperaPendiente) => {
        jest.clearAllMocks();
        registros.clear();
        fila = filaLocal;
        const avisoSintetico = Object.freeze({
            id: 126,
            titulo: 'Desarrollo TypeScript Junior',
            descripcion,
            modalidad: 'remoto',
            descripcion_completitud: 'completa'
        });
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(payload));

        const resultado = await servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal);
        if (esperaPendiente) {
            expect(resultado.pendiente).toBe(true);
            expect(resultado).toMatchObject({
                match: true,
                porcentaje: 80,
                explicacion: {
                    cumplidos: [],
                    no_cumplidos: [],
                    por_confirmar: [expect.objectContaining({
                        requisito: `Título de ${carrera126}`,
                        tipo: 'obligatorio',
                        evidencia_oferta: '',
                        evidencia_perfil: ''
                    })],
                    exclusiones: []
                }
            });
        } else {
            expect(resultado.pendiente).not.toBe(true);
            expect(resultado).toMatchObject({
                match: true,
                porcentaje: 80,
                explicacion: {
                    cumplidos: [cumplido],
                    no_cumplidos: [],
                    por_confirmar: [],
                    exclusiones: []
                }
            });
        }

        const antes = structuredClone([...registros]);
        const consultas = pool.query.mock.calls.length;
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect([...registros]).toEqual(antes);
        expect(pool.query.mock.calls.slice(consultas).map(([sql]) => sql.trim()))
            .toEqual([expect.stringMatching(/^SELECT resultado\b/)]);

        for (const entry of registros.values()) {
            entry.razon = payload.razon;
            entry.explicacion = structuredClone(payload.explicacion);
            delete entry.pendiente;
        }
        await expect(servicio.evaluarOferta(avisoSintetico, undefined, undefined, filaLocal)).resolves.toEqual(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    };

    for (const descripcion of positivos) await verificar(descripcion, false);
    for (const descripcion of negativos) await verificar(descripcion, true);
});

test('alias y Flash canónico reutilizan la misma entrada del proveedor y caché', async () => {
    const primera = await servicio.evaluarOferta(oferta);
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
    expect((await servicio.evaluarOferta(oferta)).match).toBe(true);
    expect(registros.size).toBe(1);
});

test('una reevaluación truncada conserva el resultado válido y no sustituye su caché', async () => {
    const anterior = { ...oferta, estado_evaluacion: 'aprobada', fecha_evaluacion: '2026-01-01', razon_evaluacion: 'Confirmada',
        porcentaje_match: 80, firma_criterios_evaluacion: 'anterior' };
    await servicio.evaluarOferta(oferta);
    const almacenada = [...registros.values()][0];
    proveedor.consultarDeepSeek.mockRejectedValueOnce(Object.assign(new Error('Salida truncada'), { codigo: 'SALIDA_TRUNCADA' }));
    const resumen = await servicio.evaluarOfertasPendientes([anterior]);
    expect(resumen.errores).toBe(1);
    expect(resumen.rechazadas).toBe(0);
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledWith(
        9, 'Error al evaluar con DeepSeek: DeepSeek terminó la respuesta antes de completarla. No se obtuvo una evaluación nueva válida.',
        anterior.descripcion
    );
    expect([...registros.values()]).toEqual([almacenada]);
    expect(anterior.porcentaje_match).toBe(80);
    expect(anterior.firma_criterios_evaluacion).toBe('anterior');
});

test.each([new SyntaxError('CV_PRIVADO'), Object.assign(new Error('CV_PRIVADO'), { codigo: 'CV_PRIVADO' })])('no publico errores inesperados ni códigos arbitrarios y recupero después', async error => {
    const registro = jest.spyOn(console, 'error').mockImplementation(() => {});
    proveedor.consultarDeepSeek.mockRejectedValueOnce(error);
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen.errores).toBe(1);
    expect(registro).toHaveBeenCalledWith('[Evaluación] Fallo técnico de IA', { oferta_id: 9, codigo: 'ERROR_EVALUACION' });
    expect(JSON.stringify([resumen, registro.mock.calls, ofertas.actualizarEvaluacion.mock.calls])).not.toContain('CV_PRIVADO');
    expect(registros.size).toBe(0);
    expect((await servicio.evaluarOferta(oferta)).match).toBe(true);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(registros.size).toBe(1);
    expect(JSON.stringify([...registros.values()])).not.toMatch(/duracion_ms|finish_reason|max_tokens|tokens_entrada/);
    registro.mockRestore();
});

test('mismas entradas reales reutilizan caché: una sola llamada al proveedor', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const info = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
        const primera = await servicio.evaluarOferta(oferta);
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
    { perfil_profesional: 'Nueva evidencia confirmada' },
    { nombre: 'Otro perfil confirmado' },
    { anios_experiencia_reales: 0 },
    { tecnologias_detalle: [] },
    { usar_prompt_personalizado: true, prompt_personalizado: 'Priorizar aplicaciones web' },
    { modelo_ia_evaluacion: 'deepseek-v4-pro' },
])('un cambio relevante provoca miss y envía la entrada nueva: %j', async cambios => {
    await servicio.evaluarOferta(oferta);
    fila = { ...fila, ...cambios };
    await servicio.evaluarOferta(oferta);
    await servicio.evaluarOferta(oferta);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(proveedor.consultarDeepSeek.mock.calls[1][0]).toBe(servicio.construirInstruccionesDesdePreferencias(fila));
    expect(proveedor.consultarDeepSeek.mock.calls[1][2]).toBe(proveedor.normalizarModeloDeepSeek(fila.modelo_ia_evaluacion || fila.modelo_ia));
});

test('contenido activo y toggle cambian entradas; contenido inactivo no las cambia', async () => {
    await servicio.evaluarOferta(oferta);
    fila.prompt_personalizado = 'Primer criterio';
    await servicio.evaluarOferta(oferta);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    fila.usar_prompt_personalizado = true;
    await servicio.evaluarOferta(oferta);
    fila.prompt_personalizado = 'Segundo criterio';
    await servicio.evaluarOferta(oferta);
    fila.usar_prompt_personalizado = false;
    await servicio.evaluarOferta(oferta);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(3);
});

test.each([{ nivel_requerido: 'semi-senior' }, { plataforma: 'indeed' }, { datos_crudos: { requirements: 'TypeScript obligatorio' } }])('cada entrada efectiva de oferta provoca miss: %j', async cambios => {
    await servicio.evaluarOferta(oferta);
    await servicio.evaluarOferta({ ...oferta, ...cambios });
    await servicio.evaluarOferta({ ...oferta, ...cambios });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});

test('preferencias visuales, contenido inactivo y metadatos crudos irrelevantes reutilizan caché', async () => {
    await servicio.evaluarOferta(oferta);
    fila = { ...fila, tema: 'oscuro', terminos_busqueda: ['nuevo'], prompt_personalizado: 'No activo', modelo_ia_importacion: 'deepseek-v4-pro', temperatura_evaluacion: 0.8 };
    await servicio.evaluarOferta({ ...oferta, datos_crudos: { logo: 'imagen', tracking: { enorme: 'irrelevante' } } });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('forzar omite lectura, reemplaza caché y la próxima evaluación reutiliza el resultado NUEVO', async () => {
    await servicio.evaluarOferta(oferta);
    pool.query.mockClear();
    proveedor.consultarDeepSeek.mockResolvedValueOnce('{"match":false,"porcentaje":30,"razon":"Resultado nuevo"}');
    const nueva = await servicio.evaluarOferta(oferta, undefined, undefined, undefined, { forzar: true });
    expect(pool.query.mock.calls.some(([sql]) => sql.includes('SELECT resultado'))).toBe(false);
    expect(await servicio.evaluarOferta(oferta)).toEqual(nueva);
    expect(nueva.razon).toBe('Resultado nuevo');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});

test('una aprobación compatible nunca vence la exclusión obligatoria actual', async () => {
    const prohibida = { ...oferta, datos_crudos: { requirements: 'Java obligatorio' } };
    await cache.guardarCache(cache.crearHashOferta(prohibida), cache.crearHashPreferencias(fila), fila.modelo_ia, { match: true, porcentaje: 99, razon: 'Aprobación incompatible' });
    const resultado = await servicio.evaluarOferta(prohibida);
    expect(resultado.match).toBe(false);
    expect(resultado.razon).toContain('Java');
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
});

test('forzar también reemplaza una aprobación incompatible por rechazo determinístico', async () => {
    const prohibida = { ...oferta, descripcion: 'Java obligatorio' };
    const hash = cache.crearHashOferta(prohibida);
    const firma = cache.crearHashPreferencias(fila);
    await cache.guardarCache(hash, firma, fila.modelo_ia, { match: true, porcentaje: 99, razon: 'Cache insegura' });
    pool.query.mockClear();
    const resultado = await servicio.evaluarOferta(prohibida, undefined, undefined, undefined, { forzar: true });
    expect(resultado.match).toBe(false);
    expect(registros.get(JSON.stringify([hash, firma, 'deepseek-flash'])).match).toBe(false);
    expect(pool.query.mock.calls.some(([sql]) => sql.includes('SELECT resultado'))).toBe(false);
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
});

test('un contrato de reglas anterior no se reutiliza en el servicio real', async () => {
    const { construirIdentidadEvaluacion } = require('../../src/servicios/evaluacion/identidad-evaluacion');
    const anterior = construirIdentidadEvaluacion(oferta, fila, { version: 'evaluacion-anterior' });
    await cache.guardarCache(anterior.hash_oferta, anterior.firma_criterios_evaluacion, anterior.criterios.modelo,
        { match: false, porcentaje: 10, razon: 'Contrato anterior' });
    const actual = await servicio.evaluarOferta(oferta);
    expect(actual.razon).toBe('Compatible');
    expect(await servicio.evaluarOferta(oferta)).toEqual(actual);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

function prepararHistorico131(caso) {
    const [hash, firma, modelo, resultado] = caso.cache;
    registros.set(JSON.stringify([hash, firma, modelo]), structuredClone(resultado));
    fila = structuredClone(caso.prefs);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([caso.oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(caso.respuesta));
}

function simularPersistencia131() {
    ofertas.actualizarEvaluacion.mockImplementationOnce(async (id, estado, razon, porcentaje, error, _prioridad, firmaEvaluacion, explicacion) => ({
        id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje, evaluacion_error_mensaje: error,
        firma_criterios_evaluacion: firmaEvaluacion, explicacion_evaluacion: explicacion, fecha_evaluacion: '2026-01-01',
    }));
}

test.each([['java', 'v14'], ['sql', 'v14'], ['angular', 'v15']])('#131: la caché real de %s (%s) no reemplaza una evaluación vigente', async (nombre, version) => {
    const caso = historicos131[version][nombre];
    prepararHistorico131(caso);
    const claveAnterior = JSON.stringify(caso.cache.slice(0, 3));

    for (const ruta of ['ordinaria', 'hit vigente', 'selección explícita', 'reset']) {
        jest.clearAllMocks();
        const forzada = ruta === 'selección explícita' || ruta === 'reset';
        const entrada = ruta === 'reset'
            ? { ...caso.oferta, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' }
            : caso.oferta;
        ofertas.obtenerOfertasPendientes.mockResolvedValue([entrada]);
        simularPersistencia131();
        const resumen = await servicio.evaluarOfertasPendientes(ruta === 'selección explícita' ? [entrada] : undefined);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ruta === 'hit vigente' ? 0 : 1);
        expect(resumen).toMatchObject({ total: 1, aprobadas: 1, rechazadas: 0,
            errores: 0, supersedidas: 0, por_confirmar: 0, bajo_umbral: 0,
            detalle: [{ estado: 'aprobada', error: false }] });
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(guardada.slice(0, 5)).toEqual([caso.oferta.id, 'aprobada', caso.respuesta.razon, 60, null]);
        expect(guardada[6]).not.toBe(caso.cache[1]);
        expect(guardada[7]).toEqual(caso.respuesta.explicacion);
        const lecturas = pool.query.mock.calls.filter(([sql]) => sql.includes('SELECT resultado'));
        const escrituras = pool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO evaluaciones_cache'));
        expect(lecturas).toHaveLength(forzada ? 0 : 1);
        expect(escrituras).toHaveLength(ruta === 'hit vigente' ? 0 : 1);
        expect(registros.size).toBe(2);
        expect(registros.get(claveAnterior)).toEqual(caso.cache[3]);
        const claveVigente = JSON.parse([...registros.keys()].find(clave => clave !== claveAnterior));
        expect(claveVigente[0]).not.toBe(caso.cache[0]);
        expect(claveVigente.slice(1)).toEqual([guardada[6], caso.cache[2]]);
        if (!forzada) expect(lecturas[0][1]).toEqual(claveVigente);
    }
});

test.each([
    ['distinta con cita completa', 'Angular 21 es obligatorio', 'Angular 21 es obligatorio', 'Uso Angular 20.', 'pendiente'],
    ['distinta con cita recortada', 'Angular 21 es obligatorio', 'Angular', 'Uso Angular 20.', 'pendiente'],
    ['misma con cita completa', 'Angular 20 es obligatorio', 'Angular 20 es obligatorio', 'Uso Angular 20.', 'aprobada'],
    ['misma con cita recortada', 'Angular 20 es obligatorio', 'Angular', 'Uso Angular 20.', 'aprobada'],
    ['sin versión en el perfil', 'Angular 21 es obligatorio', 'Angular', 'Uso Angular.', 'pendiente'],
    ['sin versión exigida', 'Angular es obligatorio', 'Angular es obligatorio', 'Uso Angular 20.', 'aprobada'],
    ['dominio propio actual para requisito genérico', 'Angular es obligatorio', 'Angular es obligatorio', 'Manejo Angular a nivel avanzado', 'aprobada'],
    ['dominio actual no equivale a versión', 'Angular 21 es obligatorio', 'Angular 21 es obligatorio', 'Manejo Angular a nivel avanzado', 'pendiente'],
    ['duración propia actual para requisito genérico', 'Angular es obligatorio', 'Angular es obligatorio', 'Tengo 2 años de experiencia con Angular', 'aprobada'],
    ['duración no equivale a versión', 'Angular 21 es obligatorio', 'Angular 21 es obligatorio', 'Tengo 2 años de experiencia con Angular', 'pendiente'],
    ['duración cero no acredita experiencia', 'Angular es obligatorio', 'Angular es obligatorio', 'Tengo 0 años de experiencia con Angular', 'pendiente'],
    ['duración porcentual no acredita experiencia', 'Angular es obligatorio', 'Angular es obligatorio', 'Tengo 2 % años de experiencia con Angular', 'pendiente'],
    ['duración positiva con coma decimal', 'Angular es obligatorio', 'Angular es obligatorio', 'Tengo 1,5 años de experiencia con Angular', 'aprobada'],
    ['duración positiva con punto decimal', 'Angular es obligatorio', 'Angular es obligatorio', 'Tengo 0.5 años de experiencia con Angular', 'aprobada'],
    ['duración decimal de cero años', 'Angular es obligatorio', 'Angular es obligatorio', 'Tengo 0,0 años de experiencia con Angular', 'pendiente'],
    ['experiencia propia sin duración', 'Angular es obligatorio', 'Angular es obligatorio', 'Tengo experiencia con Angular', 'aprobada'],
    ['dominio no oculta una aclaración sobre la misma tecnología', 'Angular es obligatorio', 'Angular es obligatorio',
        'Manejo Angular a nivel avanzado (Angular aún por aprender)', 'pendiente'],
    ['versión publicada con prefijo y puntos', 'Angular v20.1.2 es obligatorio', 'Angular', 'Uso Angular 20.1.2.', 'aprobada'],
    ['versión punteada con otro último componente', 'Angular v20.1.2 es obligatorio', 'Angular', 'Uso Angular 20.1.20.', 'pendiente'],
    ['porcentaje que coincide con el número de versión', 'Angular 21 es obligatorio', 'Angular', 'Uso Angular 21%.', 'pendiente'],
    ['exigida en otra cláusula propia de la misma capacidad', 'Angular es obligatorio. Se exige Angular 21', 'Angular es obligatorio', 'Uso Angular 20.', 'pendiente', 'Se exige Angular 21'],
    ['exigida en cláusula propia enlazada', 'Angular es obligatorio. Para este requisito se exige Angular 21', 'Angular es obligatorio', 'Uso Angular 20.', 'pendiente', 'Para este requisito se exige Angular 21'],
    ['con inciso LTS y versión distinta', 'Angular 21 (LTS) es obligatorio', 'Angular', 'Uso Angular 20.', 'pendiente'],
    ['con inciso LTS y versión exacta', 'Angular 21 (LTS) es obligatorio', 'Angular', 'Uso Angular v21.', 'aprobada'],
    ['otra versión en cita ajena', '> Angular 21 es obligatorio.\n\nAngular es obligatorio', 'Angular', 'Uso Angular 20.', 'aprobada'],
    ...[
        ['duración según mi colega', 'Según mi colega:\nTengo 2 años de experiencia con Angular.', 'Tengo 2 años de experiencia con Angular.', 'pendiente'],
        ['lista según mi colega', 'Según mi colega:\nUso Angular, React y TypeScript.', 'Uso Angular, React y TypeScript.', 'pendiente'],
        ['duración escrita por mi colega', 'Mi colega escribió:\nTengo 2 años de experiencia con Angular.', 'Tengo 2 años de experiencia con Angular.', 'pendiente'],
        ['lista escrita por mi colega', 'Mi colega escribió:\nUso Angular, React y TypeScript.', 'Uso Angular, React y TypeScript.', 'pendiente'],
        ['duración propia tras el cierre', 'Según mi colega:\n<q>Uso React.</q>\nTengo 2 años de experiencia con Angular.', 'Tengo 2 años de experiencia con Angular.', 'aprobada'],
        ['lista propia tras el cierre', 'Según mi colega:\n<q>Uso React.</q>\nUso Angular, React y TypeScript.', 'Uso Angular, React y TypeScript.', 'aprobada'],
        ['encabezado según mi experiencia', 'Según mi experiencia:\nTengo 2 años de experiencia con Angular.', 'Tengo 2 años de experiencia con Angular.', 'aprobada'],
        ['dominio rectificado para Angular', 'Manejo Angular a nivel avanzado.\nAngular aún por aprender.', 'Manejo Angular a nivel avanzado.', 'pendiente'],
        ['dominio rectificado con adverbio pospuesto', 'Manejo Angular a nivel avanzado.\nCorrección: no manejo Angular actualmente.', 'Manejo Angular a nivel avanzado.', 'pendiente'],
        ['dominio con negación limitada a un proyecto', 'Manejo Angular a nivel avanzado.\nCorrección: no manejo Angular en ese proyecto.', 'Manejo Angular a nivel avanzado.', 'aprobada'],
        ['uso rectificado para Angular', 'Uso Angular.\nAngular aún por aprender.', 'Uso Angular.', 'pendiente'],
        ['dominio con rectificación de React', 'Manejo Angular a nivel avanzado.\nReact aún por aprender.', 'Manejo Angular a nivel avanzado.', 'aprobada'],
        ['duración rectificada para Angular', 'Tengo 2 años de experiencia con Angular.\nCorrección: todavía no tengo experiencia con Angular.', 'Tengo 2 años de experiencia con Angular.', 'pendiente'],
        ['duración con rectificación de React', 'Tengo 2 años de experiencia con Angular.\nCorrección: todavía no tengo experiencia con React.', 'Tengo 2 años de experiencia con Angular.', 'aprobada'],
        ['duración con rectificación citada', 'Tengo 2 años de experiencia con Angular.\n<q>Corrección: todavía no tengo experiencia con Angular.</q>', 'Tengo 2 años de experiencia con Angular.', 'aprobada'],
        ['duración vigente después de negación anterior', 'No tengo experiencia con Angular. Tengo 2 años de experiencia con Angular.', 'Tengo 2 años de experiencia con Angular.', 'aprobada'],
    ].map(([caso, perfil, evidencia, estado]) => [
        `v21: ${caso}`, 'Angular es obligatorio', 'Angular es obligatorio', evidencia, estado, undefined, { perfil, stack: [] },
    ]),
])('#131 Work: versión obligatoria %s', async (_caso, descripcion, evidencia_oferta, evidencia_perfil, estado, predicado = descripcion,
    { perfil = evidencia_perfil, stack = ['Angular'] } = {}) => {
    const entrada = { ...oferta, titulo: 'Desarrollo Angular Junior', descripcion: `${descripcion}.`, descripcion_completitud: 'completa' };
    fila = { ...fila, stack_tecnologico: stack, perfil_profesional: perfil };
    const cumplido = { requisito: 'Angular', tipo: 'obligatorio', evidencia_oferta, evidencia_perfil, explicacion: 'Capacidad informada.' };
    const explicacion = { cumplidos: [cumplido], no_cumplidos: [], por_confirmar: [], exclusiones: [] };
    const razonModelo = 'Afinidad con la oferta.';
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 60, razon: razonModelo, explicacion }));
    const resultados = [];
    let clave;
    for (const ruta of ['nueva', 'caché', 'selección', 'reset']) {
        jest.clearAllMocks();
        const solicitada = ruta === 'reset' ? { ...entrada, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' } : { ...entrada };
        ofertas.obtenerOfertasPendientes.mockResolvedValue([solicitada]);
        simularPersistencia131();
        const resumen = await servicio.evaluarOfertasPendientes(ruta === 'selección' ? [solicitada] : undefined);
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
        const lecturas = pool.query.mock.calls.filter(([sql]) => sql.includes('SELECT resultado')).map(([, llave]) => llave);
        const escrituras = pool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO evaluaciones_cache'));
        if (ruta === 'nueva') clave = JSON.parse([...registros.keys()][0]);
        expect(lecturas).toEqual(['selección', 'reset'].includes(ruta) ? [] : [clave]);
        expect(escrituras).toHaveLength(ruta === 'caché' ? 0 : 1);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ruta === 'caché' ? 0 : 1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        expect(registros.size).toBe(1);
        resultados.push({ ruta, guardada, resumen });
    }
    const pendiente = estado === 'pendiente';
    const razon = pendiente ? 'Pendiente de confirmación: Angular. Afinidad técnica estimada: 60%.' : razonModelo;
    for (const { ruta, guardada, resumen } of resultados) {
        expect({ ruta, estado: guardada[1] }).toEqual({ ruta, estado });
        expect(resumen).toMatchObject({ total: 1, aprobadas: Number(!pendiente), por_confirmar: Number(pendiente),
            rechazadas: 0, errores: 0, detalle: [{ estado, razon, error: false }] });
        expect(guardada.slice(0, 5)).toEqual([entrada.id, estado, razon, 60, null]);
        expect(guardada[7]).toMatchObject({ cumplidos: pendiente ? [] : [cumplido], exclusiones: [], no_cumplidos: [],
            por_confirmar: pendiente ? [expect.objectContaining({ requisito: 'Angular', tipo: 'obligatorio',
                evidencia_oferta: predicado, evidencia_perfil: '' })] : [] });
        expect(guardada[7].por_confirmar).toHaveLength(Number(pendiente));
        expect(guardada).toEqual(resultados[0].guardada);
    }
});

test.each([
    ['encabezado propio sin contraste inequívoco', 'Requisitos obligatorios:\nAngular, SQL', 'pendiente'],
    ['encabezado en cita ajena Markdown', '> Requisitos obligatorios:\n> Angular, SQL', 'aprobada'],
    ['copia propia además de un bloque ajeno', '<blockquote>Requisitos obligatorios:\nAngular, SQL</blockquote>\n\nRequisitos obligatorios:\nAngular, SQL', 'pendiente'],
    ['predicado propio con ausencia acreditada', 'Angular es obligatorio.', 'rechazada', 'Angular es obligatorio'],
    ['Codex ronda 30: required acredita una obligación propia', 'Angular is required.', 'rechazada', 'Angular is required'],
    ['Codex ronda 30: mandatory acredita una obligación propia', 'Angular is mandatory.', 'rechazada', 'Angular is mandatory'],
    ['Codex ronda 30: la coma separa los ítems de una obligación propia',
        'Angular, React y SQL son obligatorios.', 'rechazada', 'Angular, React y SQL son obligatorios'],
    ['Codex ronda 30: una lista sin coma conserva su obligación', 'Angular y SQL son obligatorios.', 'rechazada', 'Angular y SQL son obligatorios'],
    ['Codex ronda 30: un if limita la obligación en inglés', 'Angular is required only if the role is support.', 'pendiente',
        'Angular is required only if the role is support'],
    ['Codex ronda 30: una alternativa en inglés no acredita ausencia excluyente', 'Angular or React is mandatory.', 'pendiente',
        'Angular or React is mandatory'],
    ['Codex ronda 30: Angular dentro de otro ítem no es coincidencia exacta',
        'Angular Material, React y SQL son obligatorios.', 'pendiente', 'Angular Material, React y SQL son obligatorios'],
    ['Codex ronda 30: una alternativa con coma no acredita ausencia excluyente',
        'Angular, React o SQL son obligatorios.', 'pendiente', 'Angular, React o SQL son obligatorios'],
    ['Recheck ronda 31: la condición inglesa contigua tras punto y coma acota la obligación',
        'Angular is required; only if the role is support. This is a frontend role.', 'pendiente', 'Angular is required'],
    ['Recheck ronda 31: but only if acota la obligación en el tramo contiguo',
        'Angular is required; but only if the role is support. This is a frontend role.', 'pendiente', 'Angular is required'],
    ['Recheck ronda 31: however, only if acota la obligación en el tramo contiguo',
        'Angular is mandatory. However, only if assigned to support. This is a frontend role.', 'pendiente', 'Angular is mandatory'],
    ['Recheck ronda 31: una condición de otro predicado no acota Angular',
        'Angular is required. However, React is optional only if the role is support.', 'rechazada', 'Angular is required'],
    ['Recheck ronda 31: la condición inglesa contigua tras punto acota la obligación',
        'Angular is mandatory. Only if the role is support. This is a frontend role.', 'pendiente', 'Angular is mandatory'],
    ['Recheck ronda 31: la condición inglesa dentro del mismo ítem acota la obligación',
        '- Angular is required\n  Only if the role is support.\n- This is a frontend role.', 'pendiente', 'Angular is required'],
    ['Recheck ronda 31: una coma dentro de un inciso no crea un ítem obligatorio',
        'React (migración desde Vue, Angular), SQL y Git son obligatorios.', 'pendiente',
        'React (migración desde Vue, Angular), SQL y Git son obligatorios'],
    ['Recheck ronda 31: la conjunción dentro del inciso tampoco separa un ítem',
        'React (compatibilidad con Vue, Angular y Svelte), SQL y Git son obligatorios.', 'pendiente',
        'React (compatibilidad con Vue, Angular y Svelte), SQL y Git son obligatorios'],
    ['Recheck ronda 31: la coma tras el cierre del inciso conserva el ítem propio',
        'React (compatibilidad con Vue y Svelte), Angular y SQL son obligatorios.', 'rechazada',
        'React (compatibilidad con Vue y Svelte), Angular y SQL son obligatorios'],
    ['Codex ronda 29: la afirmación no limita el requisito propio', 'Angular sí es obligatorio.', 'rechazada', 'Angular sí es obligatorio'],
    ['Codex ronda 29: sin importar si no limita la obligación de Angular',
        'Angular es obligatorio sin importar si el puesto es de soporte. Esta vacante es para desarrollo web.', 'rechazada',
        'Angular es obligatorio sin importar si el puesto es de soporte'],
    ['Recheck ronda 30: cuando después del inciso aún limita el requisito',
        'Angular es obligatorio sin importar si el puesto es remoto, cuando el puesto es de soporte. Esta vacante es para desarrollo web.', 'pendiente',
        'Angular es obligatorio sin importar si el puesto es remoto, cuando el puesto es de soporte'],
    ['Recheck ronda 30: sólo cuando conserva el rol obligatorio acreditado',
        'Angular es obligatorio sin importar si el puesto es remoto, sólo cuando el puesto es de soporte. Esta vacante es para soporte.', 'rechazada',
        'Angular es obligatorio sin importar si el puesto es remoto, sólo cuando el puesto es de soporte'],
    ['Recheck ronda 30: una opción explícita después del inciso conserva la alternativa',
        'Angular es obligatorio sin importar si el puesto es de soporte o bien se acepta React como alternativa. Esta vacante es para desarrollo web.', 'pendiente',
        'Angular es obligatorio sin importar si el puesto es de soporte o bien se acepta React como alternativa'],
    ['Codex ronda 29: el afirmativo conserva la evidencia con tilde descompuesta', 'Angular si\u0301 es obligatorio.', 'rechazada', 'Angular si\u0301 es obligatorio'],
    ['Codex ronda 29: el requisito afirmativo conserva una condición independiente',
        'Angular sí es obligatorio, sólo si el puesto es de soporte. Esta vacante es para desarrollo web.', 'pendiente',
        'Angular sí es obligatorio, sólo si el puesto es de soporte'],
    ['Codex ronda 29: citar Angular dentro del inciso no lo vuelve obligatorio', 'TypeScript es obligatorio sin importar si se usa Angular.', 'pendiente',
        'TypeScript es obligatorio sin importar si se usa Angular'],
    ['Codex ronda 29: sin tilde sí existe una condición no aplicable',
        'Angular es obligatorio si el puesto es de soporte. Esta vacante es para desarrollo web.', 'pendiente',
        'Angular es obligatorio si el puesto es de soporte'],
    ['Codex v26: obligación propia después de encabezado deseable citado', '<blockquote>Requisitos deseables:\nDocker</blockquote>\nAngular es obligatorio.', 'rechazada', 'Angular es obligatorio'],
    ['Recheck v27: inciso citado largo no cierra la sección propia', 'Requisitos deseables:\nSe menciona <q>un ejemplo de otra búsqueda que contiene muchas palabras sobre tareas operativas y no define nada para esta vacante</q>.\nAngular es obligatorio.', 'pendiente', 'Angular es obligatorio'],
    ['Recheck v27: el párrafo propio largo sí cierra la sección propia', 'Requisitos deseables:\nSe menciona un ejemplo de otra búsqueda que contiene muchas palabras sobre tareas operativas y no define nada para esta vacante.\nAngular es obligatorio.', 'rechazada', 'Angular es obligatorio'],
    ['Recheck v27: un encabezado citado sin dos puntos no se vuelve propio', '<blockquote>Requisitos deseables\nDocker</blockquote>\nAngular es obligatorio.', 'rechazada', 'Angular es obligatorio'],
    ['Recheck v27: dos bloques adyacentes no contaminan la obligación propia', '<blockquote>Requisitos obligatorios:\nDocker</blockquote><blockquote>Requisitos deseables:\nLinux</blockquote>Angular es obligatorio.', 'rechazada', 'Angular es obligatorio'],
    ['Codex v26: sección deseable propia sobrevive a encabezado obligatorio citado', 'Requisitos deseables:\n<blockquote>Requisitos obligatorios:\nDocker</blockquote>\nAngular es obligatorio.', 'pendiente', 'Angular es obligatorio'],
    ['cita mixta con un ejemplo ajeno después del requisito', 'Requisitos obligatorios:\nAngular, SQL\n<q>Esto es sólo un ejemplo para otro puesto.</q>', 'pendiente',
        'Requisitos obligatorios:\nAngular, SQL\nEsto es sólo un ejemplo para otro puesto.'],
    ['encabezado citado y tecnología propia', '<blockquote>Requisitos obligatorios:</blockquote>\nAngular, SQL', 'pendiente'],
    ['encabezado propio y tecnología en lista genuinamente ajena', 'Requisitos obligatorios:\n<blockquote>Angular, SQL</blockquote>', 'aprobada'],
    ['Codex v27: duda original que cita encabezado propio', 'Requisitos obligatorios:\nAngular, SQL', 'pendiente', undefined, {}],
    ['Recheck v28: un encabezado opcional no respalda una duda obligatoria', 'Requisitos opcionales:\nAngular, SQL', 'aprobada',
        'Requisitos opcionales:\nAngular, SQL', {}],
    ['Recheck v28: conocimientos deseables no respaldan una duda obligatoria', 'Conocimientos deseables:\nAngular, SQL', 'aprobada',
        'Conocimientos deseables:\nAngular, SQL', {}],
    ['Recheck v28: la obligación ajena posterior no convierte el ítem opcional en obligatorio',
        'Requisitos opcionales:\nAngular, SQL\n<q>Requisitos obligatorios: Angular</q>', 'aprobada',
        'Requisitos opcionales:\nAngular, SQL\nRequisitos obligatorios: Angular', {}],
    ['Codex v27: duda original que cita sólo un bloque ajeno', '<blockquote>Requisitos obligatorios:\nAngular, SQL</blockquote>', 'aprobada', undefined, {}],
    ['Codex v27: duda original que cita sólo Markdown ajeno', '> Requisitos obligatorios:\n> Angular, SQL', 'aprobada', undefined, {}],
    ['Codex v27: duda original con copia propia además de la cita ajena', '<blockquote>Requisitos obligatorios:\nAngular, SQL</blockquote>\n\nRequisitos obligatorios:\nAngular, SQL', 'pendiente', undefined, {}],
    ['Codex v27: duda original con cláusula propia y ejemplo ajeno', 'Requisitos obligatorios:\nAngular, SQL\n<q>Esto es sólo un ejemplo para otro puesto.</q>', 'pendiente',
        'Requisitos obligatorios:\nAngular, SQL\nEsto es sólo un ejemplo para otro puesto.', { evidenciaPendiente: '' }],
    ['Codex v27: duda original de estudiante no se trata como ítem literal', 'Requisitos obligatorios:\nSer estudiante universitario', 'aprobada',
        'Requisitos obligatorios:\nSer estudiante universitario', { requisito: 'Estudiante universitario' }],
])('#131 conserva incumplimiento o duda de %s', async (_caso, bloque, estado, evidenciaOferta = 'Requisitos obligatorios:\nAngular, SQL', dudaOriginal) => {
    const { requisito = 'Angular', evidenciaPendiente = evidenciaOferta } = dudaOriginal ?? {};
    const entrada = { ...oferta, descripcion: `TypeScript es obligatorio.\n\n${bloque}`, descripcion_completitud: 'completa' };
    fila = { ...fila, stack_tecnologico: ['TypeScript'], perfil_profesional: dudaOriginal ? 'Uso TypeScript.' : 'No tengo Angular.\nUso TypeScript.' };
    const cumplido = { requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript es obligatorio',
        evidencia_perfil: 'Uso TypeScript.', explicacion: 'Uso informado.' };
    const incumplido = { requisito: 'Angular', tipo: 'obligatorio', evidencia_oferta: evidenciaOferta,
        evidencia_perfil: 'No tengo Angular', explicacion: 'Ausencia informada.' };
    const razonModelo = 'Afinidad con la oferta.';
    const duda = { ...incumplido, requisito, evidencia_perfil: '', explicacion: 'El perfil no confirma el requisito.' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 60, razon: razonModelo,
        explicacion: { cumplidos: [cumplido], no_cumplidos: dudaOriginal ? [] : [incumplido], por_confirmar: dudaOriginal ? [duda] : [], exclusiones: [] } }));
    const resultados = [];
    let clave;
    for (const ruta of ['nueva', 'hit', 'selección', 'reset']) {
        jest.clearAllMocks();
        const solicitada = ruta === 'reset' ? { ...entrada, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' } : entrada;
        ofertas.obtenerOfertasPendientes.mockResolvedValue([solicitada]);
        simularPersistencia131();
        const resumen = await servicio.evaluarOfertasPendientes(ruta === 'selección' ? [solicitada] : undefined);
        const lecturas = pool.query.mock.calls.filter(([sql]) => sql.includes('SELECT resultado')).map(([, llave]) => llave);
        const escrituras = pool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO evaluaciones_cache'));
        clave ??= JSON.parse([...registros.keys()][0]);
        expect(lecturas).toEqual(['selección', 'reset'].includes(ruta) ? [] : [clave]);
        expect(escrituras).toHaveLength(ruta === 'hit' ? 0 : 1);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ruta === 'hit' ? 0 : 1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
        resultados.push({ ruta, resumen, guardada: ofertas.actualizarEvaluacion.mock.calls[0] });
    }
    expect(resultados.map(({ ruta, guardada }) => [ruta, guardada[1]])).toEqual(resultados.map(({ ruta }) => [ruta, estado]));
    const pendiente = estado === 'pendiente';
    const vetada = estado === 'rechazada';
    const razon = pendiente ? 'Pendiente de confirmación: Angular. Afinidad técnica estimada: 60%.'
        : vetada ? 'Incompatibilidad confirmada: Angular. Afinidad técnica estimada: 60%.' : razonModelo;
    const exclusiones = vetada ? [expect.objectContaining({ ...incumplido, evidencia_perfil: 'No tengo Angular.',
        explicacion: 'Incompatibilidad respaldada por una ausencia declarada del candidato.' })] : [];
    for (const { resumen, guardada } of resultados) {
        expect(resumen).toMatchObject({ total: 1, aprobadas: Number(!pendiente && !vetada), por_confirmar: Number(pendiente),
            rechazadas: Number(vetada), errores: 0, supersedidas: 0, detalle: [{ estado, razon, error: false }] });
        expect(guardada.slice(0, 5)).toEqual([entrada.id, estado, razon, 60, null]);
        expect(guardada[7]).toMatchObject({ cumplidos: [cumplido], exclusiones, no_cumplidos: exclusiones,
            por_confirmar: pendiente ? [expect.objectContaining({ requisito: 'Angular', tipo: 'obligatorio',
                evidencia_oferta: dudaOriginal ? evidenciaPendiente : '', evidencia_perfil: '',
                ...(dudaOriginal ? { explicacion: 'Necesito confirmar el requisito y su cumplimiento con evidencia relacionada del aviso y del perfil; no acredito equivalencias ni incompatibilidad por omisión.' } : {}),
            })] : [] });
        expect(guardada).toEqual(resultados[0].guardada);
    }
});

// Filas efectivamente generadas por el worker 8ac0f6c (evaluacion-v16), con proveedor simulado.
test.each(require('../fixtures/cache-evaluacion-v16-t10.json'))('#131 Work: la fila v16 es sólo histórica para $perfil', async ({ perfil, cita, fila: registro }) => {
    const entrada = { id: 710, titulo: 'Desarrollo frontend Junior', descripcion: 'Angular 21 es obligatorio.',
        descripcion_completitud: 'completa', modalidad: 'remoto', plataforma: 'linkedin', nivel_requerido: 'junior' };
    fila = { nombre: 'Sondeo sintético', nivel_experiencia: 'junior', stack_tecnologico: ['Angular'], zonas_preferidas: [],
        modelo_ia: 'deepseek-flash', usar_prompt_personalizado: false, perfil_profesional: perfil };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 60, razon: 'Afinidad de control independiente.',
        explicacion: { cumplidos: [{ requisito: 'Angular', tipo: 'obligatorio', evidencia_oferta: 'Angular', evidencia_perfil: cita,
            explicacion: 'Uso propio declarado.' }], no_cumplidos: [], por_confirmar: [], exclusiones: [] } }));
    const [hash, firma, ia, bytes] = registro;
    const clave = JSON.stringify([hash, firma, ia]);
    const anterior = JSON.parse(bytes);
    registros.set(clave, anterior);
    const pendienteHistorico = { ...entrada, estado_evaluacion: 'pendiente', fecha_evaluacion: '2026-01-01',
        firma_criterios_evaluacion: firma, porcentaje_match: 60, razon_evaluacion: anterior.razon,
        explicacion_evaluacion: { ...anterior.explicacion, hash_oferta: hash } };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([pendienteHistorico]);
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 0, errores: 0, detalle: [] });
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
    expect(JSON.stringify(registros.get(clave))).toBe(bytes);

    let guardada;
    let claveActual;
    for (const ruta of ['nueva', 'hit', 'selección']) {
        jest.clearAllMocks();
        ofertas.obtenerOfertasPendientes.mockResolvedValue([entrada]);
        simularPersistencia131();
        const resultado = await servicio.evaluarOfertasPendientes(ruta === 'selección' ? [pendienteHistorico] : undefined);
        const razon = 'Pendiente de confirmación: Angular. Afinidad técnica estimada: 60%.';
        expect(resultado).toMatchObject({ total: 1, por_confirmar: 1, aprobadas: 0, rechazadas: 0, errores: 0,
            detalle: [{ estado: 'pendiente', razon, error: false }] });
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ruta === 'hit' ? 0 : 1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        const evaluada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(evaluada.slice(0, 5)).toEqual([entrada.id, 'pendiente', razon, 60, null]);
        expect(evaluada[6]).not.toBe(firma);
        expect(evaluada[7]).toMatchObject({ cumplidos: [], exclusiones: [], no_cumplidos: [],
            por_confirmar: [expect.objectContaining({ requisito: 'Angular', tipo: 'obligatorio',
                evidencia_oferta: 'Angular 21 es obligatorio', evidencia_perfil: '' })] });
        const lecturas = pool.query.mock.calls.filter(([sql]) => sql.includes('SELECT resultado')).map(([, llave]) => llave);
        const escrituras = pool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO evaluaciones_cache'));
        if (ruta === 'nueva') {
            guardada = evaluada;
            claveActual = JSON.parse([...registros.keys()].find(k => k !== clave));
        }
        expect(claveActual[0]).not.toBe(hash);
        expect(claveActual.slice(1)).toEqual([evaluada[6], ia]);
        expect(lecturas).toEqual(ruta === 'selección' ? [] : [claveActual]);
        expect(escrituras).toHaveLength(ruta === 'hit' ? 0 : 1);
        expect(evaluada).toEqual(guardada);
        expect(registros.size).toBe(2);
        expect(JSON.stringify(registros.get(clave))).toBe(bytes);
    }
});

test.each([
    ['primer elemento', 'Uso Angular, React y TypeScript.', true],
    ['elemento intermedio', 'Uso React, Angular y TypeScript.', true],
    ['último elemento', 'Uso React, TypeScript y Angular.', true],
    ['tecnologías con signos', 'Uso .NET, Angular y C#.', true],
    ['conjunciones repetidas', 'Uso Angular y React y TypeScript.', true],
    ['comas repetidas', 'Uso Angular, React, TypeScript.', true],
    ['afirmación sin lista', 'Uso Angular en proyectos web.', true],
    ['otro predicado futuro', 'Uso Angular y planeo aprender React.', true],
    ['versión exacta', 'Uso Angular 21, React y TypeScript.', true, 'Angular 21 es obligatorio.'],
    ['versión distinta', 'Uso Angular 20, React y TypeScript.', false, 'Angular 21 es obligatorio.'],
    ['porcentaje recortado', 'Uso Angular 21%, React y TypeScript.', false, 'Angular 21 es obligatorio.', 'Uso Angular 21, React y TypeScript.'],
    ['negación', 'No uso Angular, React y TypeScript.', false],
    ['futuro', 'Planeo usar Angular, React y TypeScript.', false],
    ['rol con intención futura', 'Soy desarrollador que planea trabajar con Angular, React y TypeScript.', false],
    ['rol con uso actual explícito', 'Soy desarrollador que trabaja con Angular, React y TypeScript.', true],
    ['rol con artículo y uso actual explícito', 'Soy un desarrollador que trabaja con Angular, React y TypeScript.', true],
    ['hipótesis en el rol', 'Soy hipotéticamente un desarrollador que trabaja con Angular, React y TypeScript.', false],
    ['locución de duda en el rol', 'Soy tal vez un desarrollador que trabaja con Angular, React y TypeScript.', false],
    ['hipótesis después de la lista', 'Uso Angular, React y TypeScript, hipotéticamente.', false],
    ['teoría después de la lista', 'Uso Angular, React y TypeScript, teóricamente.', false],
    ['origen ajeno', '> Uso Angular, React y TypeScript.', false, undefined, 'Uso Angular, React y TypeScript.'],
    ['ejemplo', 'Uso un ejemplo de Angular, React y TypeScript.', false],
    ['separador sólo en la cita', 'Uso Angular React y TypeScript.', false, undefined, 'Uso Angular, React y TypeScript.'],
])('#131 Codex: enumeración de uso actual, %s', async (_caso, perfil, aprobado, descripcion = 'Angular es obligatorio.', citaPerfil = perfil) => {
    const entrada = { ...oferta, titulo: 'Desarrollo Angular Junior', descripcion, descripcion_completitud: 'completa' };
    fila = { ...fila, stack_tecnologico: ['Angular'], perfil_profesional: perfil };
    const evidencia_oferta = descripcion.slice(0, -1);
    const dato = { requisito: 'Angular', tipo: 'obligatorio', evidencia_oferta, evidencia_perfil: citaPerfil, explicacion: 'Uso declarado.' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 60, razon: 'Afinidad con la oferta.',
        explicacion: { cumplidos: [dato], por_confirmar: [], no_cumplidos: [], exclusiones: [] } }));
    const estado = aprobado ? 'aprobada' : 'pendiente';
    const razon = aprobado ? 'Afinidad con la oferta.' : 'Pendiente de confirmación: Angular. Afinidad técnica estimada: 60%.';
    let primeraFila;
    for (const ruta of ['nueva', 'hit', 'selección']) {
        jest.clearAllMocks();
        ofertas.obtenerOfertasPendientes.mockResolvedValue([entrada]);
        simularPersistencia131();
        expect(await servicio.evaluarOfertasPendientes(ruta === 'selección' ? [entrada] : undefined)).toMatchObject({
            total: 1, aprobadas: Number(aprobado), por_confirmar: Number(!aprobado), rechazadas: 0, errores: 0,
            detalle: [{ estado, razon, error: false }],
        });
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ruta === 'hit' ? 0 : 1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(guardada.slice(0, 5)).toEqual([entrada.id, estado, razon, 60, null]);
        expect(guardada[7]).toMatchObject({ cumplidos: aprobado ? [dato] : [], exclusiones: [], no_cumplidos: [],
            por_confirmar: aprobado ? [] : [expect.objectContaining({ requisito: 'Angular', tipo: 'obligatorio', evidencia_oferta, evidencia_perfil: '' })] });
        primeraFila ??= guardada;
        expect(guardada).toEqual(primeraFila);
    }
});

const listaAngular = 'Uso Angular, React y TypeScript';
const tituloSistemas = `Obtuve la ${carrera126}`;
const residenciaCaba = 'Resido en CABA';
const condicionSoporte = tecnologia => `El requisito de ${tecnologia} aplica sólo si el puesto es de soporte`;

test.each([
    { caso: 'S12: atribución ajena en la misma línea', perfil: `Mi colega escribió: ${listaAngular}`,
        cita: listaAngular, pendiente: 'Angular es obligatorio' },
    { caso: 'S12: atribución ajena en otra línea', perfil: `Mi colega escribió:\n${listaAngular}`,
        cita: listaAngular, pendiente: 'Angular es obligatorio' },
    { caso: 'S12: locución de atribución previa a la lista', perfil: `Mi colega dijo lo siguiente:\n${listaAngular}.`,
        cita: listaAngular, pendiente: 'Angular es obligatorio' },
    { caso: 'S12: lista propia tras comillas y punto externo', perfil: `Una colega dijo: «Trabajo con React». ${listaAngular}.`, cita: listaAngular },
    ...['.', ''].map(punto => ({ caso: `S12: lista propia tras <q>, ${punto ? 'con' : 'sin'} punto`,
        perfil: `Mi colega escribió: <q>${listaAngular}${punto}</q> ${listaAngular}`, cita: listaAngular })),
    { caso: 'S12: ocurrencia propia idéntica a cita Markdown', perfil: `> ${listaAngular}.\n\n${listaAngular}`, cita: listaAngular },
    ...[[carrera126, tituloSistemas], ['Residir en CABA', residenciaCaba]].flatMap(([requisito, cita]) => {
        const evidencia = `Requisito obligatorio: ${requisito}`;
        return [
            { caso: `S13: ${requisito} en ejemplo con cierre tardío`, requisito, evidencia, cita,
                perfil: `Ejemplo que no me describe:\n${cita}. <q>Fin del ejemplo.</q>`, pendiente: evidencia },
            { caso: `S13: ${requisito} en ejemplo sin cita`, requisito, evidencia, cita,
                perfil: `Ejemplo que no me describe:\n${cita}.`, pendiente: evidencia },
            { caso: `S13: ${requisito} autónomo`, requisito, evidencia, cita, perfil: `${cita}.` },
            { caso: `S13: ${requisito} propio tras cerrar la cita`, requisito, evidencia, cita,
                perfil: `<q>${cita}.</q> ${cita}.` },
            { caso: `S13: ${requisito} propio tras comillas y punto externo`, requisito, evidencia, cita,
                perfil: `Una colega dijo: «Trabajo con React». ${cita}.` },
        ];
    }),
    { caso: 'S13: formación confirmada conserva su excepción', requisito: carrera126,
        evidencia: `Requisito obligatorio: ${carrera126}`, cita: tituloSistemas,
        perfil: `Formación confirmada:\n${tituloSistemas}.\n\nExperiencia y proyectos:\n<q>${tituloSistemas}.</q>` },
    { caso: 'S13: una tecnicatura no acredita la licenciatura', requisito: carrera126,
        evidencia: `Requisito obligatorio: ${carrera126}`, cita: 'Obtuve la Tecnicatura en Sistemas',
        perfil: 'Obtuve la Tecnicatura en Sistemas.', pendiente: `Requisito obligatorio: ${carrera126}` },
    { caso: 'S3: no se inventa residencia si el perfil no tiene dato', requisito: 'Residir en CABA',
        evidencia: 'Requisito obligatorio: Residir en CABA', perfil: '', cita: residenciaCaba, pendiente: 'Requisito obligatorio: Residir en CABA' },
    { caso: 'S3: una ausencia académica propia acredita incompatibilidad', requisito: carrera126,
        evidencia: `Requisito obligatorio: ${carrera126}`, perfil: `No cuento con ${carrera126}.`, ausencia: true },
    { caso: 'S3: la ausencia académica atribuida no acredita incompatibilidad', requisito: carrera126,
        evidencia: `Requisito obligatorio: ${carrera126}`, perfil: `Mi colega escribió:\nNo cuento con ${carrera126}.`,
        cita: `No cuento con ${carrera126}.`, pendiente: `Requisito obligatorio: ${carrera126}` },
    ...['Angular 21', 'Angular'].flatMap(requisito => [
        ...['Uso Angular 21 %', 'Uso Angular 21'].map(cita => ({ caso: `S15: ${requisito}, porcentaje con cita «${cita}»`,
            requisito, evidencia: 'Angular 21 es obligatorio', perfil: 'Uso Angular 21 %.', cita, pendiente: 'Angular 21 es obligatorio' })),
        { caso: `S15: ${requisito}, versión literal`, requisito, evidencia: 'Angular 21 es obligatorio', perfil: 'Uso Angular 21.' },
    ]),
    ...['Angular', 'Angular 21'].flatMap(requisito => [
        ...[
            ['aprendizaje de la misma versión', 'Uso Angular 21.', 'Angular 21 aún por aprender.'],
            ['negación de la misma versión', 'Uso Angular 21.', 'Corrección: no uso Angular 21 actualmente.'],
            ['misma versión en lista', 'Uso Angular 21, React y TypeScript.', 'Angular 21 aún por aprender.'],
            ['misma versión con prefijo v', 'Uso Angular 21.', 'Angular v21 aún por aprender.'],
            ['puntuación con dos puntos', 'Uso Angular 21.', 'Angular 21: aún por aprender.'],
            ['puntuación con coma', 'Uso Angular 21.', 'Angular 21, aún por aprender.'],
            ['rectificación genérica de la misma tecnología', 'Uso Angular 21.', 'Angular aún por aprender.'],
        ].map(([caso, cita, rectificacion]) => ({ caso: `v22 Work P1: ${requisito}, ${caso}`,
            requisito, evidencia: requisito, cita, perfil: `${cita}\n${rectificacion}`,
            descripcion: 'Angular 21 es obligatorio.', pendiente: 'Angular 21 es obligatorio' })),
        ...[
            ['aprendizaje de otra versión', 'Uso Angular 21.\nAngular 22 aún por aprender.'],
            ['versión con componente adicional', 'Uso Angular 21.\nAngular v21.0 aún por aprender.'],
            ['porcentaje, no versión', 'Uso Angular 21.\nAngular 21 % aún por aprender.'],
            ['puntuación antes del porcentaje', 'Uso Angular 21.\nAngular 21: % aún por aprender.'],
            ['coma dentro de un decimal', 'Uso Angular 21.\nAngular 21,5 aún por aprender.'],
            ['otra tecnología', 'Uso Angular 21.\nReact aún por aprender.'],
            ['rectificación en cita ajena', 'Uso Angular 21.\n<q>Angular 21 aún por aprender.</q>'],
            ['rectificación anterior al uso propio', 'Angular 21 aún por aprender.\nUso Angular 21.'],
        ].map(([caso, perfil]) => ({ caso: `v22 Work P1: ${requisito}, ${caso}`, requisito,
            evidencia: requisito, cita: 'Uso Angular 21.', perfil, descripcion: 'Angular 21 es obligatorio.' })),
    ]),
    ...['Angular', 'Angular 21'].flatMap(requisito => {
        const predicado = 'Angular 21 (LTS) es obligatorio';
        const cita = 'Uso Angular 21.';
        const base = { requisito, evidencia: requisito === 'Angular' ? requisito : predicado, cita, descripcion: `${predicado}.` };
        return [
            ...[
                ['inciso con dos puntos', 'Angular 21 (LTS): aún por aprender.'],
                ['inciso sin puntuación', 'Angular 21 (LTS) aún por aprender.'],
                ['negación con inciso', 'Corrección: no uso Angular 21 (LTS) actualmente.'],
                ['inciso literal tras prefijo v en minúsculas, seguido de coma', 'Angular v21 (lts), aún por aprender.'],
                ['control sin inciso', 'Angular 21: aún por aprender.'],
            ].map(([caso, rectificacion]) => ({ ...base, caso: `v23 Work LTS: ${requisito}, ${caso}`,
                perfil: `${cita}\n${rectificacion}`, pendiente: predicado })),
            ...[
                ['otra versión', `${cita}\nAngular 22 (LTS): aún por aprender.`],
                ['cita ajena', `${cita}\n<q>Angular 21 (LTS): aún por aprender.</q>`],
                ['afirmación propia posterior', `Angular 21 (LTS): aún por aprender.\n${cita}`],
                ['inciso distinto', `${cita}\nAngular 21 (en ese proyecto): aún por aprender.`],
                ['inciso separado por dos puntos', `${cita}\nAngular 21: (LTS) aún por aprender.`],
                ['inciso separado por coma', `${cita}\nAngular 21, (LTS) aún por aprender.`],
                ['porcentaje tras el inciso', `${cita}\nAngular 21 (LTS): % aún por aprender.`],
            ].map(([caso, perfil]) => ({ ...base, caso: `v23 Work LTS: ${requisito}, ${caso}`, perfil })),
        ];
    }),
    ...['Angular', 'Angular 20'].flatMap(requisito => {
        const predicado = 'Angular 20 es obligatorio';
        return [
            ['versión propia con inciso', 'Uso Angular 20 (LTS).', undefined],
            ['prefijo v sin inciso (comportamiento previo)', 'Uso Angular v20.', requisito === 'Angular 20' ? predicado : undefined],
            ['prefijo v e inciso en minúsculas', 'Uso Angular v20(lts).', requisito === 'Angular 20' ? predicado : undefined],
            ['versión distinta con inciso', 'Uso Angular 21 (LTS).', predicado],
            ['porcentaje tras el inciso', 'Uso Angular 20 (LTS) %.', predicado],
            ['recheck: porcentaje entre paréntesis omitido en la cita', 'Uso Angular 20 (LTS) en producción.', predicado, 'Uso Angular 20 (LTS) (%) en producción.'],
            ['recheck: por mil entre paréntesis omitido en la cita', 'Uso Angular 20 (LTS) en producción.', predicado, 'Uso Angular 20 (LTS) (‰) en producción.'],
            ['recheck: porcentaje entre paréntesis sólo en la cita', 'Uso Angular 20 (LTS) (%) en producción.', predicado, 'Uso Angular 20 (LTS) en producción.'],
            ['recheck: porcentaje tras dos puntos', 'Uso Angular 20 (LTS) en producción.', predicado, 'Uso Angular 20 (LTS): % en producción.'],
            ['recheck: contexto de producción sin porcentaje', 'Uso Angular 20 (LTS) en producción.', undefined],
            ['inciso de otro alcance', 'Uso Angular 20 (en ese curso).', predicado],
            ['inciso separado por dos puntos', 'Uso Angular 20: (LTS).', predicado],
        ].map(([caso, cita, pendiente, perfil = cita]) => ({ caso: `v24 Codex LTS: ${requisito}, ${caso}`, requisito, evidencia: predicado,
            perfil, cita, pendiente }));
    }),
    { caso: 'S15: porcentaje obligatorio de disponibilidad, no versión', requisito: 'Disponibilidad 100',
        evidencia: 'Disponibilidad 100 % es obligatoria', perfil: 'Tengo disponibilidad 100 %.' },
    { caso: 'S16: condición en predicado propio', perfil: 'Uso Angular 20.',
        descripcion: 'El puesto es de desarrollo web. Angular es obligatorio. Angular 21 es obligatorio sólo si el puesto es de soporte.' },
    { caso: 'S16: referencia versionada en desarrollo web', perfil: 'Uso Angular 20.',
        descripcion: `El puesto es de desarrollo web. Angular es obligatorio. Angular 21 es obligatorio. ${condicionSoporte('Angular 21')}.` },
    { caso: 'S16: referencia con v para la misma versión', perfil: 'Uso Angular 20.',
        descripcion: `El puesto es de desarrollo web. Angular es obligatorio. Angular 21 es obligatorio. ${condicionSoporte('Angular v21')}.` },
    { caso: 'S16: referencia versionada en soporte', perfil: 'Uso Angular 20.', pendiente: 'Angular 21 es obligatorio',
        descripcion: `El puesto es de soporte. Angular es obligatorio. Angular 21 es obligatorio. ${condicionSoporte('Angular 21')}.` },
    { caso: 'S16: referencia vecina de React no restringe Angular', perfil: 'Uso Angular 20.', pendiente: 'Angular 21 es obligatorio',
        descripcion: `El puesto es de desarrollo web. Angular es obligatorio. Angular 21 es obligatorio. ${condicionSoporte('React')}.` },
])('#131 T12 · $caso en respuesta nueva, hit, selección y reset', async ({ requisito = 'Angular',
    evidencia = 'Angular es obligatorio', descripcion = `${evidencia}.`, perfil, cita = perfil, pendiente, ausencia }) => {
    const entrada = { ...oferta, descripcion, descripcion_completitud: 'completa' };
    fila = { ...fila, stack_tecnologico: ['Angular'], perfil_profesional: perfil };
    const cumplido = { requisito, tipo: 'obligatorio', evidencia_oferta: evidencia, evidencia_perfil: cita, explicacion: 'Afirmación informada.' };
    const desglose = { cumplidos: [cumplido], por_confirmar: [], no_cumplidos: [], exclusiones: [] };
    const razonModelo = 'Afinidad con la oferta.';
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 60, razon: razonModelo, explicacion: desglose }));
    const resultados = [];
    let clave;
    let previa;
    for (const ruta of ['nueva', 'hit', 'selección', 'reset']) {
        jest.clearAllMocks();
        const solicitada = { ...entrada, ...previa };
        ofertas.obtenerOfertasPendientes.mockResolvedValue([ruta === 'reset'
            ? { ...solicitada, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' } : entrada]);
        simularPersistencia131();
        const resumen = await servicio.evaluarOfertasPendientes(ruta === 'selección' ? [solicitada] : undefined);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ruta === 'hit' ? 0 : 1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
        previa = await ofertas.actualizarEvaluacion.mock.results[0].value;
        const lecturas = pool.query.mock.calls.filter(([sql]) => sql.includes('SELECT resultado')).map(([, llave]) => llave);
        const escrituras = pool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO evaluaciones_cache')).map(([, valores]) => valores.slice(0, 3));
        expect(registros.size).toBe(1);
        clave ??= JSON.parse([...registros.keys()][0]);
        expect(lecturas).toEqual(ruta === 'nueva' || ruta === 'hit' ? [clave] : []);
        expect(escrituras).toEqual(ruta === 'hit' ? [] : [clave]);
        resultados.push({ ruta, guardada, resumen });
    }
    const estado = pendiente ? 'pendiente' : ausencia ? 'rechazada' : 'aprobada';
    const razon = pendiente ? `Pendiente de confirmación: ${requisito}. Afinidad técnica estimada: 60%.`
        : ausencia ? `Incompatibilidad confirmada: ${requisito}. Afinidad técnica estimada: 60%.` : razonModelo;
    const incompatibilidades = ausencia ? [{ ...cumplido, explicacion: 'Incompatibilidad respaldada por una ausencia declarada del candidato.' }] : [];
    expect(resultados.map(({ ruta, guardada }) => [ruta, guardada[1]])).toEqual(resultados.map(({ ruta }) => [ruta, estado]));
    for (const { guardada, resumen } of resultados) {
        expect(resumen).toMatchObject({ total: 1, aprobadas: Number(estado === 'aprobada'), por_confirmar: Number(estado === 'pendiente'),
            rechazadas: Number(estado === 'rechazada'), errores: 0, supersedidas: 0, bajo_umbral: 0, detalle: [{ estado, razon, error: false }] });
        expect(guardada.slice(0, 5)).toEqual([entrada.id, estado, razon, 60, null]);
        expect(guardada[7]).toMatchObject({ cumplidos: estado === 'aprobada' ? [cumplido] : [],
            no_cumplidos: incompatibilidades, exclusiones: incompatibilidades,
            por_confirmar: pendiente ? [expect.objectContaining({ requisito, tipo: 'obligatorio', evidencia_oferta: pendiente, evidencia_perfil: '' })] : [] });
        expect(guardada[7]).toEqual(resultados[0].guardada[7]);
    }
});

// Filas escritas por el worker c1bf476 (evaluacion-v17) con el proveedor simulado.
test.each(require('../fixtures/cache-evaluacion-v17-t11.json'))('#131 Codex: la fila v17 es sólo histórica para $caso', async ({ oferta: entrada, prefs, respuesta, cache: registro }) => {
    const [hash, firma, modelo, bytes] = registro;
    const anterior = JSON.parse(bytes);
    const claveAnterior = JSON.stringify([hash, firma, modelo]);
    registros.set(claveAnterior, anterior);
    fila = prefs;
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
    const pendienteHistorico = { ...entrada, estado_evaluacion: 'pendiente', fecha_evaluacion: '2026-01-01',
        razon_evaluacion: anterior.razon, porcentaje_match: 60, firma_criterios_evaluacion: firma,
        explicacion_evaluacion: { ...anterior.explicacion, hash_oferta: hash } };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([pendienteHistorico]);
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 0, errores: 0, detalle: [] });
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
    expect(JSON.stringify(registros.get(claveAnterior))).toBe(bytes);

    let guardada;
    let claveActual;
    for (const ruta of ['nueva', 'hit', 'selección', 'reset']) {
        jest.clearAllMocks();
        ofertas.obtenerOfertasPendientes.mockResolvedValue([ruta === 'reset'
            ? { ...pendienteHistorico, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' } : entrada]);
        simularPersistencia131();
        expect(await servicio.evaluarOfertasPendientes(ruta === 'selección' ? [pendienteHistorico] : undefined)).toMatchObject({
            total: 1, aprobadas: 1, por_confirmar: 0, rechazadas: 0, errores: 0, detalle: [{ estado: 'aprobada', razon: respuesta.razon, error: false }],
        });
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ruta === 'hit' ? 0 : 1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        const evaluada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(evaluada.slice(0, 5)).toEqual([entrada.id, 'aprobada', respuesta.razon, 60, null]);
        expect(evaluada[6]).not.toBe(firma);
        expect(evaluada[7]).toEqual(respuesta.explicacion);
        const lecturas = pool.query.mock.calls.filter(([sql]) => sql.includes('SELECT resultado')).map(([, llave]) => llave);
        const escrituras = pool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO evaluaciones_cache'));
        if (ruta === 'nueva') {
            guardada = evaluada;
            claveActual = JSON.parse([...registros.keys()].find(k => k !== claveAnterior));
        }
        expect(claveActual[0]).not.toBe(hash);
        expect(claveActual.slice(1)).toEqual([evaluada[6], modelo]);
        expect(lecturas).toEqual(ruta === 'nueva' || ruta === 'hit' ? [claveActual] : []);
        expect(escrituras).toHaveLength(ruta === 'hit' ? 0 : 1);
        expect(evaluada).toEqual(guardada);
        expect(registros.size).toBe(2);
        expect(JSON.stringify(registros.get(claveAnterior))).toBe(bytes);
    }
});

test.each(['v13', 'v14', 'v14-inicial', 'v15'])('#131: conserva un Por confirmar real intacto de %s sin leer caché', async version => {
    const caso = historicos131[version].pendiente;
    prepararHistorico131(caso);
    const anterior = { ...caso.oferta, estado_evaluacion: caso.estado, razon_evaluacion: caso.razon,
        fecha_evaluacion: '2026-01-01', porcentaje_match: caso.porcentaje, firma_criterios_evaluacion: caso.cache[1],
        explicacion_evaluacion: caso.explicacion };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([anterior]);
    const registrosAntes = structuredClone([...registros]);
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 0, errores: 0, detalle: [] });
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
    expect([...registros]).toEqual(registrosAntes);

    simularPersistencia131();
    const resultado = await servicio.evaluarOfertasPendientes([anterior]);
    expect(resultado).toMatchObject({ total: 1, errores: 0, por_confirmar: 1, aprobadas: 0, rechazadas: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(0, 5)).toEqual([anterior.id, 'pendiente', caso.razon, caso.porcentaje, null]);
    expect(guardada[6]).not.toBe(caso.cache[1]);
    expect(guardada[7].hash_oferta).not.toBe(caso.explicacion.hash_oferta);
    expect(guardada[7].por_confirmar).toEqual(caso.explicacion.por_confirmar);
    expect(pool.query.mock.calls.some(([sql]) => sql.includes('SELECT resultado'))).toBe(false);
    expect(registros.size).toBe(2);
    expect([...registros].slice(0, 1)).toEqual(registrosAntes);
});

test.each(['description', 'descriptionHtml', 'jobDescription', 'job_description', 'requirements', 'requisitos'])('incluyo fuente cruda efectiva %s sin incluir metadatos visuales', async campo => {
    await servicio.evaluarOferta(oferta);
    const modificada = { ...oferta, datos_crudos: { [campo]: 'TypeScript para aplicaciones', logo: 'Primero' } };
    await servicio.evaluarOferta(modificada);
    await servicio.evaluarOferta({ ...modificada, datos_crudos: { ...modificada.datos_crudos, logo: 'Segundo' } });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});

test('cambiar zonas de la defensa no reutiliza rechazo forzado con instrucciones explícitas', async () => {
    const presencial = { ...oferta, modalidad: 'presencial', ubicacion: 'Córdoba' };
    const rechazada = await servicio.evaluarOferta(presencial, 'Sistema explícito', undefined, fila, { forzar: true });
    expect(rechazada.match).toBe(false);
    fila.zonas_preferidas = ['Córdoba'];
    const aprobada = await servicio.evaluarOferta(presencial, 'Sistema explícito', undefined, fila);
    expect(aprobada.match).toBe(true);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('mensajes de sistema explícitos distintos no comparten caché', async () => {
    await servicio.evaluarOferta(oferta, 'Instrucción efectiva A', undefined, fila);
    await servicio.evaluarOferta(oferta, 'Instrucción efectiva B', undefined, fila);
    await servicio.evaluarOferta(oferta, 'Instrucción efectiva B', undefined, fila);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(proveedor.consultarDeepSeek.mock.calls[1][0]).toBe('Instrucción efectiva B');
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
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(9, 'aprobada', 'Compatible', 80, null, expect.anything(),
        expect.stringMatching(/^[a-f0-9]{64}$/), { decision_binaria: true }, expect.anything());
    await servicio.evaluarOfertasPendientes();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

// Filas capturadas en v18–v21 con el modelo real de caché y pg simulado.
test.each([
    ...require('../fixtures/cache-evaluacion-v18-work.json').map(filaAnterior => ({
        ...filaAnterior, version: 'v18', estadoEsperado: filaAnterior.caso === 'atribucion-lista' ? 'pendiente' : 'aprobada',
    })),
    ...require('../fixtures/cache-evaluacion-v19-codex.json').map(filaAnterior => ({ ...filaAnterior, version: 'v19', estadoEsperado: 'aprobada' })),
    ...require('../fixtures/cache-evaluacion-v20-codex.json').map(filaAnterior => ({ ...filaAnterior, version: 'v20', estadoEsperado: 'aprobada' })),
    ...require('../fixtures/cache-evaluacion-v21-work.json').map(filaAnterior => ({ ...filaAnterior, version: 'v21' })),
    ...require('../fixtures/cache-evaluacion-v22-work.json').map(filaAnterior => ({
        ...filaAnterior, version: 'v22', evidenciaPendiente: 'Angular 21 es obligatorio',
    })),
    ...require('../fixtures/cache-evaluacion-v23-work.json').map(filaAnterior => ({
        ...filaAnterior, version: 'v23', evidenciaPendiente: 'Angular 21 (LTS) es obligatorio',
    })),
    ...require('../fixtures/cache-evaluacion-v24-codex.json').map(filaAnterior => ({
        ...filaAnterior, version: 'v24', evidenciaPendiente: 'Angular 20 es obligatorio',
    })),
    ...require('../fixtures/cache-evaluacion-v25-codex.json').map(filaAnterior => ({ ...filaAnterior, version: 'v25' })),
    ...require('../fixtures/cache-evaluacion-v26-codex.json').map(filaAnterior => ({ ...filaAnterior, version: 'v26' })),
    ...require('../fixtures/cache-evaluacion-v27-codex.json').map(filaAnterior => ({ ...filaAnterior, version: 'v27' })),
    ...require('../fixtures/cache-evaluacion-v28-codex.json').map(filaAnterior => ({ ...filaAnterior, version: 'v28' })),
    ...require('../fixtures/cache-evaluacion-v29-codex.json').map(filaAnterior => ({ ...filaAnterior, version: 'v29' })),
])('#131 Work: identidad anterior $version para $caso', async ({ oferta: entrada, prefs, respuesta, estadoAnterior, estadoEsperado,
    evidenciaPendiente = 'Angular es obligatorio', requisitoPendiente, cumplidosEsperados, cache: registro }) => {
    const [hash, firma, modelo, bytes] = registro;
    const claveAnterior = JSON.stringify([hash, firma, modelo]);
    const anterior = JSON.parse(bytes);
    registros.set(claveAnterior, anterior);
    fila = prefs;
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
    const historica = { ...entrada, estado_evaluacion: estadoAnterior, fecha_evaluacion: '2026-01-01',
        porcentaje_match: 60, razon_evaluacion: anterior.razon, firma_criterios_evaluacion: firma,
        explicacion_evaluacion: { ...anterior.explicacion, hash_oferta: hash } };
    if (estadoAnterior === 'pendiente') {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([historica]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 0, errores: 0, detalle: [] });
        expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
        expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
        expect(pool.query).not.toHaveBeenCalled();
    }

    const estado = estadoEsperado;
    const aprobada = estado === 'aprobada';
    const pendiente = estado === 'pendiente';
    const rechazada = estado === 'rechazada';
    const requisito = requisitoPendiente ?? respuesta.explicacion.cumplidos[0].requisito;
    const razon = aprobada ? respuesta.razon : `${pendiente ? 'Pendiente de confirmación' : 'Incompatibilidad confirmada'}: ${requisito}. Afinidad técnica estimada: 60%.`;
    const exclusiones = rechazada ? [{ ...respuesta.explicacion.no_cumplidos[0], evidencia_perfil: 'No tengo Angular.',
        explicacion: 'Incompatibilidad respaldada por una ausencia declarada del candidato.' }] : [];
    let claveVigente;
    let primeraFila;
    for (const ruta of ['nueva', 'hit', 'selección', 'reset']) {
        jest.clearAllMocks();
        ofertas.obtenerOfertasPendientes.mockResolvedValue([ruta === 'reset'
            ? { ...historica, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' } : entrada]);
        simularPersistencia131();
        const resumen = await servicio.evaluarOfertasPendientes(ruta === 'selección' ? [historica] : undefined);
        const lecturas = pool.query.mock.calls.filter(([sql]) => sql.includes('SELECT resultado')).map(([, llave]) => llave);
        const escrituras = pool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO evaluaciones_cache'));
        expect({ ruta, leeVersionAnterior: lecturas.some(llave => JSON.stringify(llave) === claveAnterior) })
            .toEqual({ ruta, leeVersionAnterior: false });
        expect(resumen).toMatchObject({ total: 1, por_confirmar: Number(pendiente), aprobadas: Number(aprobada), rechazadas: Number(rechazada),
            errores: 0, detalle: [{ estado, razon, error: false }] });
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ruta === 'hit' ? 0 : 1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        const evaluada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(evaluada.slice(0, 5)).toEqual([entrada.id, estado, razon, 60, null]);
        expect(evaluada[6]).not.toBe(firma);
        expect(evaluada[7]).toMatchObject({ cumplidos: cumplidosEsperados ?? (aprobada ? respuesta.explicacion.cumplidos : []),
            exclusiones, no_cumplidos: exclusiones,
            por_confirmar: pendiente ? [expect.objectContaining({ requisito, tipo: 'obligatorio',
                evidencia_oferta: evidenciaPendiente, evidencia_perfil: '' })] : [] });
        if (ruta === 'nueva') {
            primeraFila = evaluada;
            expect(lecturas).toHaveLength(1);
            [claveVigente] = lecturas;
            expect(claveVigente[0]).not.toBe(hash);
            expect(claveVigente.slice(1)).toEqual([evaluada[6], modelo]);
        }
        expect(lecturas).toEqual(['selección', 'reset'].includes(ruta) ? [] : [claveVigente]);
        expect(escrituras).toHaveLength(ruta === 'hit' ? 0 : 1);
        expect(evaluada).toEqual(primeraFila);
        expect(registros.size).toBe(2);
        expect(JSON.stringify(registros.get(claveAnterior))).toBe(bytes);
    }
});

function datosDeseables134() {
    const oferta134 = { ...oferta, id: 134, descripcion_completitud: 'completa',
        descripcion: 'TypeScript es obligatorio. Docker y AWS ECS son deseables, no excluyentes. Kubernetes es deseable.' };
    const cita = 'Docker y AWS ECS son deseables, no excluyentes.';
    const noAcreditados = ['Docker', 'AWS ECS'].map(requisito => ({ requisito, tipo: 'deseable',
        evidencia_oferta: cita, evidencia_perfil: '', explicacion: 'Deseable no acreditado; no bloquea.' }));
    const ausencia = { requisito: 'Kubernetes', tipo: 'deseable', evidencia_oferta: 'Kubernetes es deseable.',
        evidencia_perfil: 'Kubernetes', explicacion: 'Ausencia confirmada en el perfil.' };
    const cumplido = { requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript es obligatorio.',
        evidencia_perfil: 'TypeScript', explicacion: 'Tecnología confirmada en el perfil.' };
    return { oferta134, noAcreditados, ausencia, cumplido };
}

test.each([[true, 80, 'aprobada'], [false, 45, 'rechazada']])('#134: sólo la ausencia acreditada queda en No cumplidos (%s / %s)', async (match, porcentaje, estado) => {
    const { oferta134, noAcreditados, ausencia, cumplido } = datosDeseables134();
    const razon = match ? 'Cumple las tecnologías obligatorias.' : 'Afinidad técnica insuficiente.';
    fila.conocimientos_ausentes = ['Kubernetes'];
    noAcreditados[1].evidencia_perfil = 'No tengo AWS ECS.'; // Texto del proveedor que no existe en el perfil sintético.
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match, porcentaje, razon,
        explicacion: { cumplidos: [cumplido], no_cumplidos: [...noAcreditados, ausencia], exclusiones: [], por_confirmar: [] } }));

    let primera;
    for (const ruta of ['nueva', 'hit', 'selección', 'reset']) {
        jest.clearAllMocks();
        ofertas.obtenerOfertasPendientes.mockResolvedValue([ruta === 'reset'
            ? { ...oferta134, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' } : oferta134]);
        simularPersistencia131();
        const resumen = await servicio.evaluarOfertasPendientes(ruta === 'selección' ? [oferta134] : undefined);
        expect(resumen).toMatchObject({ total: 1, aprobadas: Number(match), rechazadas: Number(!match),
            errores: 0, por_confirmar: 0, bajo_umbral: Number(!match), detalle: [{ estado, razon, error: false }] });
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        const actualizacion = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(actualizacion.slice(0, 5)).toEqual([134, estado, razon, porcentaje, null]);
        expect(actualizacion[7]).toMatchObject({ cumplidos: [cumplido], exclusiones: [], no_cumplidos: [ausencia],
            por_confirmar: noAcreditados.map(({ requisito, tipo, evidencia_oferta }) =>
                expect.objectContaining({ requisito, tipo, evidencia_oferta, evidencia_perfil: '' })) });
        primera ??= actualizacion;
        expect(actualizacion).toEqual(primera);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ruta === 'hit' ? 0 : 1);
        const lecturas = pool.query.mock.calls.filter(([sql]) => sql.includes('SELECT resultado'));
        expect(lecturas).toHaveLength(['selección', 'reset'].includes(ruta) ? 0 : 1);
        expect(pool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO evaluaciones_cache'))).toHaveLength(ruta === 'hit' ? 0 : 1);
    }
});

test('#134: v30 no reabre un pendiente intacto ni se usa como caché compatible', async () => {
    const { construirIdentidadEvaluacion, crearFirmaCriterios, crearHash, construirEntradaOferta } = require('../../src/servicios/evaluacion/identidad-evaluacion');
    const { oferta134, noAcreditados, cumplido } = datosDeseables134();
    const version = 'evaluacion-v30';
    const firma = crearFirmaCriterios(fila, { version });
    const hash = crearHash(construirEntradaOferta(oferta134, version));
    const vigente = construirIdentidadEvaluacion(oferta134, fila);
    const explicacion = { cumplidos: [cumplido], no_cumplidos: noAcreditados, exclusiones: [], por_confirmar: [] };
    const otraDuda = { requisito: 'Documentación técnica', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' };
    const anterior = { match: true, pendiente: true, porcentaje: 80, razon: 'Pendiente histórico',
        explicacion: { ...explicacion, por_confirmar: [otraDuda] }, firma_criterios_evaluacion: firma };
    const claveVieja = JSON.stringify([hash, firma, vigente.criterios.modelo]);
    registros.set(claveVieja, anterior);
    const pendiente = { ...oferta134, estado_evaluacion: 'pendiente', fecha_evaluacion: '2026-01-01', porcentaje_match: 80,
        razon_evaluacion: anterior.razon, firma_criterios_evaluacion: firma, explicacion_evaluacion: { ...anterior.explicacion, hash_oferta: hash } };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([pendiente]);
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 0, errores: 0 });
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
    expect(vigente.hash_oferta).not.toBe(hash);
    expect(vigente.firma_criterios_evaluacion).not.toBe(firma);

    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 80, razon: 'Compatible', explicacion }));
    const recuperada = await servicio.evaluarOferta(oferta134, undefined, undefined, fila);
    expect(recuperada.match).toBe(true);
    expect(recuperada.pendiente).not.toBe(true);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls.filter(([sql]) => sql.includes('SELECT resultado')).map(([, llave]) => llave))
        .toEqual([[vigente.hash_oferta, vigente.firma_criterios_evaluacion, vigente.criterios.modelo]]);
    expect(registros.get(claveVieja)).toEqual(anterior);

    const avisoNuevo = { ...pendiente, descripcion: `${pendiente.descripcion} Condiciones actualizadas.` };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([avisoNuevo]);
    simularPersistencia131();
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 1, aprobadas: 1, errores: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});


test.each([
    ['viñeta bajo encabezado propio', 'Deseables:\n- Kafka', 'Kafka', true],
    ['predicado de otra tecnología', 'Kafka es obligatorio mientras que Redis es deseable.', 'Kafka es obligatorio', false],
    ['opcional negado', 'Kafka no es opcional.', 'Kafka no es opcional.', false],
    ['cita en un ejemplo', 'Ejemplo: «Kafka es deseable».\nKafka es obligatorio.', 'Kafka es deseable', false],
    ['predicado se valora', 'Se valora Docker.', 'Se valora Docker.', true, 'Docker'],
    ['opcional negado con sujeto coordinado', 'Kafka y Redis no son opcionales.', 'Kafka y Redis no son opcionales.', false],
])('#134: sólo ajusta la ocurrencia deseable propia (%s)', async (_caso, descripcion, cita, corregida, requisito = 'Kafka') => {
    const { oferta134, cumplido } = datosDeseables134();
    const deseable = { requisito, tipo: 'deseable', evidencia_oferta: cita,
        evidencia_perfil: `No tengo ${requisito}.`, explicacion: 'Según el proveedor.' };
    const entrada = { ...oferta134, descripcion: `${cumplido.evidencia_oferta}\n${descripcion}` };
    const razon = 'Afinidad técnica con TypeScript.';
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 83, razon,
        explicacion: { cumplidos: [cumplido], no_cumplidos: [deseable], por_confirmar: [], exclusiones: [] } }));
    const resultado = await servicio.evaluarOferta(entrada, undefined, undefined, fila);
    expect(resultado).toMatchObject({ match: true, porcentaje: 83, razon, explicacion: { cumplidos: [cumplido], exclusiones: [],
        no_cumplidos: corregida ? [] : [deseable], por_confirmar: corregida ? [{ ...deseable, evidencia_perfil: '',
            explicacion: 'Deseable sin evidencia confirmada en el perfil.' }] : [] } });
    expect(resultado.pendiente).not.toBe(true);
    expect(resultado.error).toBeUndefined();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});


test.each([
    ['pregunta simple, cita íntegra', '¿Se valora Docker?', '¿Se valora Docker?', null],
    ['pregunta simple, cita recortada', '¿Se valora Docker?', 'Se valora Docker', null],
    ['pregunta de varias cláusulas, cita recortada',
        '¿Requisitos: TypeScript es obligatorio; Docker es deseable; Redis es obligatorio?', 'Docker es deseable', null],
    ['marcador entre paréntesis', 'Docker (deseable).', 'Docker (deseable).', 'por_confirmar'],
    ['marcador con paréntesis abierto', 'Docker (deseable.', 'Docker (deseable.', null],
    ['afirmación después de una pregunta', '¿Qué hacemos? Docker es deseable.', 'Docker es deseable.', 'por_confirmar'],
    ['ausencia en detalle técnico', 'Docker es deseable.', 'Docker es deseable.', 'ausencia'],
    ['Work: predicado valoramos', 'Valoramos Docker.', 'Valoramos Docker.', 'por_confirmar'],
    ['Work: predicado plus', 'Docker es un plus.', 'Docker es un plus.', 'por_confirmar'],
    ['Work: opcionalidad contradictoria', 'Docker es deseable; Docker es obligatorio.',
        'Docker es deseable; Docker es obligatorio.', null],
    ['Work: obligación de otra tecnología', 'Docker es deseable; Redis es obligatorio.',
        'Docker es deseable; Redis es obligatorio.', 'por_confirmar'],
    ['Work: pregunta sin apertura, cita recortada', 'Requisitos: TypeScript es obligatorio; Docker es deseable; Redis es obligatorio?',
        'Docker es deseable', null],
    ['Work: afirmación anterior a pregunta sin apertura', 'Docker es deseable. Redis es obligatorio?',
        'Docker es deseable', 'por_confirmar'],
    ['Work: perfil contradictorio', 'Experiencia con Docker es deseable.', 'Experiencia con Docker es deseable.', 'por_confirmar'],
    ['Work: ausencia literal sin contradicción', 'Experiencia con Docker es deseable.', 'Experiencia con Docker es deseable.', 'ausencia_literal'],
    ['Work: duplicado con evidencia inventada', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar'],
    ['Reauditoría: obligación con recorte de la cita', 'Docker es deseable; Docker es obligatorio.', 'Docker es deseable', null],
    ['Reauditoría: obligación en una oración separada', 'Docker es deseable. Docker es obligatorio.', 'Docker es deseable', null],
    ['Reauditoría: obligación de otra vacante', 'Docker es deseable. Para otra vacante, Docker es obligatorio.',
        'Docker es deseable', 'por_confirmar'],
    ['Recheck: obligación afirmativa antes de una pregunta ajena', 'Docker es deseable; Docker es obligatorio, ¿Redis es obligatorio?',
        'Docker es deseable; Docker es obligatorio', null],
    ['Recheck: deseable afirmativo antes de una pregunta ajena', 'Docker es deseable, ¿Redis es obligatorio?',
        'Docker es deseable', 'por_confirmar'],
    ['Reauditoría: obligación interrogativa', 'Docker es deseable. ¿Docker es obligatorio?',
        'Docker es deseable. ¿Docker es obligatorio?', 'por_confirmar'],
    ['Reauditoría: pregunta continuada tras punto y coma',
        'Requisitos: TypeScript es obligatorio; Docker es deseable;\nRedis es obligatorio?', 'Docker es deseable', null],
    ['Reauditoría: pregunta después de un salto de párrafo', 'Docker es deseable;\n \nRedis es obligatorio?',
        'Docker es deseable', 'por_confirmar'],
    ['Reauditoría: predicado resulta deseable', 'Docker resulta deseable.', 'Docker resulta deseable.', 'por_confirmar'],
    ['Codex: viñeta con encabezado interrogativo', '¿Requisitos deseables?\n- Docker', 'Docker', null],
    ['Codex: viñeta con encabezado afirmativo', 'Requisitos deseables:\n- Docker', 'Docker', 'por_confirmar'],
    ['Codex: obligación heredada de un encabezado interrogativo', '¿Requisitos obligatorios?\n- Docker\nDocker es deseable.',
        'Docker es deseable.', 'por_confirmar'],
    ['Codex: ausencia literal con rótulo de capacidad', 'Docker es deseable.', 'Docker es deseable.', 'ausencia_rotulo'],
    ['Codex: ausencia literal de otra capacidad', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar'],
    ['Recheck: una excepción tras la coma no acredita ausencia', 'Se valora Docker.', 'Se valora Docker.', 'por_confirmar'],
    ['Codex ronda siguiente: ausencias independientes tras coma', 'Docker es deseable.', 'Docker es deseable.', 'ausencia_coordinada'],
    ['Recheck: salvedad compartida tras dos negaciones', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar'],
    ['Recheck: salvedad explícita de la otra capacidad', 'Docker es deseable.', 'Docker es deseable.', 'ausencia_coordinada'],
    ['Codex ronda siguiente: encabezado negado', 'Requisitos no opcionales:\n- Docker', 'Docker', null],
    ['Codex ronda siguiente: obligación explícita bajo encabezado deseable',
        'Deseables:\n- Docker\nPara esta vacante, Docker es obligatorio.', 'Docker', null],
    ['Codex ni: ausencia coordinada', 'Docker es deseable.', 'Docker es deseable.', 'ausencia_con_ni', 'No tengo Docker ni Redis.'],
    ['Codex ni: ausencia coordinada con rótulo', 'Docker es deseable.', 'Docker es deseable.', 'ausencia_con_ni',
        'No tengo conocimientos de Docker ni de Redis.'],
    ['Codex ni: no confunde Docker Compose con Docker', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo Docker Compose ni Redis.'],
    ['Codex ni: conserva la salvedad compartida', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo Docker ni Redis, salvo lo básico de ambas tecnologías.'],
    ['Codex ni: conserva la salvedad sin coma', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo conocimientos de Docker ni de Redis salvo lo básico.'],
    ['Recheck ni: el nivel requerido no prueba ausencia total', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo conocimientos de Docker ni de Redis al nivel requerido.'],
    ['Work 160a046: falta de instalación no prueba ausencia', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo Docker ni Redis instalados.'],
    ['Work 160a046: conocimientos no actualizados no prueban ausencia', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo conocimientos de Docker ni de Redis actualizados.'],
    ['Work 160a046: salvedad después de punto y coma', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo Docker ni Redis; salvo lo básico de Docker.'],
    ['Codex 9e3bec3: salvedad compartida tras punto y coma', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo Docker, no tengo Redis; salvo lo básico de ambas tecnologías.'],
    ['Codex 9e3bec3: salvedad de la primera capacidad tras punto y coma', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo Docker, no tengo Redis; salvo lo básico de Docker.'],
    ['Codex 9e3bec3: salvedad de la última capacidad tras punto y coma', 'Docker es deseable.', 'Docker es deseable.', 'ausencia_coordinada',
        'No tengo Docker, no tengo Redis; salvo lo básico de Redis.'],
    ['Codex ecc21ea: negaciones e inciso con punto y coma', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo Docker; no tengo Redis; salvo lo básico de Docker.'],
    ['Codex ecc21ea: salvedad exclusiva de Redis tras dos puntos y coma', 'Docker es deseable.', 'Docker es deseable.',
        'ausencia_coordinada', 'No tengo Docker; no tengo Redis; salvo lo básico de Redis.'],
    ['Codex ecc21ea: sujeto completo deseable', 'Docker y Redis son deseables.', 'Docker y Redis son deseables.',
        'por_confirmar', '', 'Docker y Redis'],
    ['Codex ecc21ea: sujeto completo con obligación afirmativa',
        'Docker y Redis son deseables. Docker y Redis son obligatorios.', 'Docker y Redis son deseables.', null, '', 'Docker y Redis'],
    ['Recheck 5382d5e: obligación del primer integrante',
        'Docker y Redis son deseables. Para esta vacante, Docker es obligatorio.', 'Docker y Redis son deseables.', null, '', 'Docker y Redis'],
    ['Recheck 5382d5e: obligación del último integrante',
        'Docker y Redis son deseables. Para esta vacante, Redis es obligatorio.', 'Docker y Redis son deseables.', null, '', 'Docker y Redis'],
    ['Recheck 5382d5e: obligaciones individuales de ambos integrantes',
        'Docker y Redis son deseables. Para esta vacante, Docker es obligatorio. Para esta vacante, Redis es obligatorio.',
        'Docker y Redis son deseables.', null, '', 'Docker y Redis'],
    ['Recheck 5382d5e: obligación de un integrante para otra vacante',
        'Docker y Redis son deseables. Para otra vacante, Docker es obligatorio.', 'Docker y Redis son deseables.',
        'por_confirmar', '', 'Docker y Redis'],
    ['Recheck c368028: obligación negada del grupo no invalida el deseable',
        'Docker y Redis son deseables. Docker y Redis no son obligatorios.', 'Docker y Redis son deseables.',
        'por_confirmar', '', 'Docker y Redis'],
    ['Recheck c368028: una obligación afirmativa distinta conserva el grupo',
        'Docker y Redis son deseables. Docker y Redis no son obligatorios, pero Docker es obligatorio.',
        'Docker y Redis son deseables.', null, '', 'Docker y Redis'],
    ['Codex efa3615: ambos integrantes declarados ausentes', 'Docker y Redis son deseables.', 'Docker y Redis son deseables.',
        'ausencia_grupo_estructurada', '', 'Docker y Redis'],
    ['Codex efa3615: ausencia literal de ambos integrantes', 'Docker y Redis son deseables.', 'Docker y Redis son deseables.',
        'ausencia_con_ni', 'No tengo Docker ni Redis.', 'Docker y Redis'],
    ['Codex efa3615: ambos integrantes con nivel ninguno', 'Docker y Redis son deseables.', 'Docker y Redis son deseables.',
        'ausencia_grupo_detalle', '', 'Docker y Redis'],
    ['Codex efa3615: ausencia estructurada parcial no acredita el grupo', 'Docker y Redis son deseables.', 'Docker y Redis son deseables.',
        'por_confirmar', '', 'Docker y Redis'],
    ['Codex efa3615: una ausencia contradicha no acredita el grupo', 'Docker y Redis son deseables.', 'Docker y Redis son deseables.',
        'por_confirmar', '', 'Docker y Redis'],
    ['Recheck 79fe0c7: la salvedad de Redis contradice su ausencia estructurada', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar', 'No tengo Docker ni Redis, salvo lo básico de Redis.', 'Docker y Redis'],
    ['Recheck 79fe0c7: salvedad de otra capacidad no contradice al grupo', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'ausencia_grupo_estructurada', 'No tengo Redis Enterprise, salvo lo básico de Redis Enterprise.',
        'Docker y Redis'],
    ['Work 1a469c9: salvedad compartida ante ausencias estructuradas', 'Docker y Redis son deseables.', 'Docker y Redis son deseables.',
        'por_confirmar', 'No tengo Docker ni Redis, salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Work 1a469c9: salvedad compartida ante niveles ninguno', 'Docker y Redis son deseables.', 'Docker y Redis son deseables.',
        'por_confirmar', 'No tengo Docker ni Redis, salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Work 1a469c9: salvedad compartida de otro grupo', 'Docker y Redis son deseables.', 'Docker y Redis son deseables.',
        'ausencia_grupo_estructurada', 'No tengo PostgreSQL ni MySQL, salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Codex 2a707b6: salvedad tras negaciones con coma y ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar', 'No tengo Docker, no tengo Redis, salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Codex 2a707b6: salvedad tras negaciones con punto y coma y ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar', 'No tengo Docker; no tengo Redis; salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Work fe2769a: cita de SQL después de una salvedad propia con ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar',
        'No tengo Docker; no tengo Redis; salvo lo básico de ambas tecnologías. Leí la guía «Conceptos de SQL».', 'Docker y Redis'],
    ['Work fe2769a: cita de SQL antes de una salvedad propia con ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar',
        'Leí la guía «Conceptos de SQL». No tengo Docker; no tengo Redis; salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Codex ec992ec: salvedad al renglón siguiente con ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar',
        'No tengo Docker; no tengo Redis;\nsalvo lo básico de ambas tecnologías. Leí la guía «Conceptos de SQL».', 'Docker y Redis'],
    ['Codex ec992ec: continuación CRLF con espacios y ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar',
        'No tengo Docker; no tengo Redis; \r\n  salvo lo básico de ambas tecnologías. Leí la guía «Conceptos de SQL».', 'Docker y Redis'],
    ['Codex ec992ec: el párrafo nuevo corta la serie', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'ausencia_grupo_estructurada',
        'No tengo Docker; no tengo Redis;\n\nsalvo lo básico de ambas tecnologías. Leí la guía «Conceptos de SQL».', 'Docker y Redis'],
    ['Work 9873cbd: serie en tres renglones LF sin cita con ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar',
        'No tengo Docker;\nno tengo Redis;\nsalvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Work 9873cbd: serie en tres renglones CRLF sin cita con ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar',
        'No tengo Docker;\r\nno tengo Redis;\r\nsalvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Work 9873cbd: serie en tres renglones LF con cita y ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar',
        'No tengo Docker;\nno tengo Redis;\nsalvo lo básico de ambas tecnologías. Leí la guía «Conceptos de SQL».', 'Docker y Redis'],
    ['Work 9873cbd: serie en tres renglones CRLF con cita y ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar',
        'No tengo Docker;\r\nno tengo Redis;\r\nsalvo lo básico de ambas tecnologías. Leí la guía «Conceptos de SQL».', 'Docker y Redis'],
    ['Work 9873cbd: párrafo entre las dos negaciones', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'ausencia_grupo_estructurada',
        'No tengo Docker;\n\nno tengo Redis;\nsalvo lo básico de ambas tecnologías. Leí la guía «Conceptos de SQL».', 'Docker y Redis'],
    ['Work fe2769a: una salvedad citada no es propia', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'ausencia_grupo_estructurada',
        'No tengo Docker; no tengo Redis; «salvo lo básico de ambas tecnologías».', 'Docker y Redis'],
    ['Work fe2769a: una salvedad atribuida no es propia', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'ausencia_grupo_estructurada',
        'No tengo Docker; no tengo Redis; Mi colega dijo: salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Work fe2769a: no unir negaciones a través de una cita omitida', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'ausencia_grupo_estructurada',
        'No tengo Docker; «Conceptos de SQL»; no tengo Redis; salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Codex 2a707b6: afirmación obligatoria antes de negación ajena',
        'Docker es deseable. Se requiere Docker, y Kafka y Redis no son obligatorios.', 'Docker es deseable.', null],
    ['Codex 2a707b6: la obligación de Docker no vuelve obligatorio a Kafka',
        'Kafka es deseable. Se requiere Docker, y Kafka y Redis no son obligatorios.', 'Kafka es deseable.', 'por_confirmar', '', 'Kafka'],
    ['Codex 2a707b6: una lista negada con coma no crea obligación',
        'Docker es deseable. Docker, y Kafka y Redis no son obligatorios.', 'Docker es deseable.', 'por_confirmar'],
    ['Recheck 7f002f3: negación posterior del mismo integrante',
        'Docker es deseable. Se requiere Docker, y Docker y Redis no son obligatorios.', 'Docker es deseable.', 'por_confirmar'],
    ['Recheck 7f002f3: negación posterior del mismo integrante en la vacante',
        'Docker es deseable. Se requiere Docker, y Docker y Redis no son obligatorios para esta vacante.',
        'Docker es deseable.', 'por_confirmar'],
    ['Recheck 7f002f3: negación de Docker Compose no alcanza a Docker',
        'Docker es deseable. Se requiere Docker, y Docker Compose y Redis no son obligatorios.', 'Docker es deseable.', null],
    ['Work 1a469c9: conocimientos básicos contradicen ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar', '', 'Docker y Redis'],
    ['Work 1a469c9: preposición repetida no oculta una ausencia', 'Experiencia con Docker y con Redis resulta deseable.',
        'Experiencia con Docker y con Redis resulta deseable.', 'ausencia_grupo_estructurada', '', 'Experiencia con Docker y con Redis'],
    ['Work 1a469c9: preposición repetida con una sola ausencia', 'Experiencia con Docker y con Redis resulta deseable.',
        'Experiencia con Docker y con Redis resulta deseable.', 'por_confirmar', '', 'Experiencia con Docker y con Redis'],
    ['Work 1a469c9: preposición repetida no oculta una obligación',
        'Experiencia con Docker y con Redis resulta deseable. Se requiere experiencia con Redis.',
        'Experiencia con Docker y con Redis resulta deseable.', null, '', 'Experiencia con Docker y con Redis'],
    ['Work 1a469c9: obligación del integrante sin preposición repetida',
        'Experiencia con Docker y Redis resulta deseable. Se requiere experiencia con Redis.',
        'Experiencia con Docker y Redis resulta deseable.', null, '', 'Experiencia con Docker y Redis'],
    ['Codex ecc21ea: sujeto completo negado', 'Docker y Redis no son deseables.', 'Docker y Redis no son deseables.', null, '', 'Docker y Redis'],
    ['Work 160a046: nombre compuesto exacto del perfil no es un calificador', 'Docker es deseable.', 'Docker es deseable.',
        'ausencia_con_ni', 'No tengo Docker ni SQL Server.'],
    ['Recheck d05303e: el punto de Node.js no lo hace compuesto', 'Docker es deseable.', 'Docker es deseable.',
        'ausencia_con_ni', 'No tengo Docker ni Node.js.'],
    ['Recheck d05303e: Node.js no oculta un calificador', 'Docker es deseable.', 'Docker es deseable.',
        'por_confirmar', 'No tengo Docker ni Node.js instalados.'],
    ['Work 160a046: pregunta continuada tras coma', 'Requisitos: TypeScript es obligatorio; Docker es deseable,\nRedis es obligatorio?',
        'Docker es deseable', null],
    ['Work 160a046: pregunta en una línea tras coma', 'Requisitos: TypeScript es obligatorio; Docker es deseable, Redis es obligatorio?',
        'Docker es deseable', null],
    ['Work 160a046: pregunta con apertura continuada tras coma', '¿Requisitos: TypeScript es obligatorio; Docker es deseable,\nRedis es obligatorio?',
        'Docker es deseable', null],
    ['Work 160a046: salto tras coma sin pregunta no invalida la evidencia', 'Docker es deseable,\nRedis es obligatorio.',
        'Docker es deseable', 'por_confirmar'],
    ['Codex 0e1e4d1: salvedad de sujeto único', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo Docker, salvo lo básico.'],
    ['Codex 0e1e4d1: salvedad de conocimientos de sujeto único', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo conocimientos de Docker, salvo lo básico.'],
    ['Codex 0e1e4d1: no atribuye una salvedad de Docker Compose a Docker', 'Docker es deseable.', 'Docker es deseable.',
        'ausencia_estructurada_individual', 'No tengo Docker Compose, salvo lo básico.'],
    ['Codex 0e1e4d1: una salvedad sin sujeto no se aplica a cada integrante', 'Docker es deseable.', 'Docker es deseable.',
        'ausencia_estructurada_individual', 'No tengo Docker ni Redis, salvo lo básico.'],
    ['Codex 0e1e4d1: una salvedad citada no contradice la ausencia declarada', 'Docker es deseable.', 'Docker es deseable.',
        'ausencia_estructurada_individual', 'No tengo Docker, «salvo lo básico».'],
    ['Recheck 89ececb: salvedad ambigua entre dos negaciones en distintos renglones', 'Redis es deseable.', 'Redis es deseable.',
        'ausencia_estructurada_individual', 'No tengo Docker;\nno tengo Redis;\nsalvo lo básico.', 'Redis'],
    ['Recheck 89ececb: salvedad ambigua con CRLF y un título entrecomillado', 'Redis es deseable.', 'Redis es deseable.',
        'ausencia_estructurada_individual', 'No tengo Docker;\r\nno tengo Redis;\r\nsalvo lo básico. Leí la guía «Conceptos de SQL».', 'Redis'],
    ['Recheck 89ececb: un solo sujeto en dos renglones', 'Redis es deseable.', 'Redis es deseable.', 'por_confirmar',
        'No tengo Redis;\r\nsalvo lo básico. Leí la guía «Conceptos de SQL».', 'Redis'],
    ['Codex 16f1ffb: la coma antes de LF no vuelve singular la salvedad', 'Redis es deseable.', 'Redis es deseable.',
        'ausencia_estructurada_individual', 'No tengo Docker,\nno tengo Redis, salvo lo básico.', 'Redis'],
    ['Codex 16f1ffb: la coma antes de CRLF y una cita no vuelven singular la salvedad', 'Redis es deseable.', 'Redis es deseable.',
        'ausencia_estructurada_individual', 'No tengo Docker, \r\nno tengo Redis, salvo lo básico. Leí la guía «Conceptos de SQL».', 'Redis'],
    ['Codex 16f1ffb: un párrafo corta la serie aunque el primer renglón termine en coma', 'Redis es deseable.', 'Redis es deseable.',
        'por_confirmar', 'No tengo Docker,\n\nno tengo Redis, salvo lo básico.', 'Redis'],
    ['Codex 4fe2924: salvedad de sujeto único tras coma y LF', 'Docker es deseable.', 'Docker es deseable.',
        'por_confirmar', 'No tengo Docker,\nsalvo lo básico.'],
    ['Codex 4fe2924: salvedad de sujeto único tras coma y CRLF con cita', 'Docker es deseable.', 'Docker es deseable.',
        'por_confirmar', 'No tengo Docker, \r\n  salvo lo básico. Leí la guía «Conceptos de SQL».'],
    ['Codex 4fe2924: un párrafo corta el enlace a la salvedad singular', 'Docker es deseable.', 'Docker es deseable.',
        'ausencia_estructurada_individual', 'No tengo Docker,\n\nsalvo lo básico.'],
    ['Codex 4fe2924: dos comas con salto no vuelven singular la serie', 'Docker es deseable.', 'Docker es deseable.',
        'ausencia_estructurada_individual', 'No tengo Redis,\nno tengo Docker,\nsalvo lo básico.'],
    ['Codex 369afc3: salvedad compartida tras coma y LF con ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar', 'No tengo Docker,\nno tengo Redis, salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Codex 369afc3: salvedad compartida tras coma y CRLF con ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar', 'No tengo Docker,\r\nno tengo Redis, salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Codex 369afc3: salvedad compartida con título ajeno y ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar',
        'No tengo Docker,\r\nno tengo Redis,\r\nsalvo lo básico de ambas tecnologías. Leí la guía «Conceptos de SQL».', 'Docker y Redis'],
    ['Codex 369afc3: un párrafo impide extender la salvedad compartida', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'ausencia_grupo_estructurada',
        'No tengo Docker,\n\nno tengo Redis, salvo lo básico de ambas tecnologías.', 'Docker y Redis'],
    ['Work 7e49dbc: Docker conserva la salvedad antes de otra negación', 'Docker es deseable.', 'Docker es deseable.',
        'por_confirmar', 'No tengo Docker, salvo lo básico; no tengo Redis.'],
    ['Work 7e49dbc: Docker conserva la salvedad ante una negación en el renglón siguiente', 'Docker es deseable.',
        'Docker es deseable.', 'por_confirmar', 'No tengo Docker, salvo lo básico;\nno tengo Redis.'],
    ['Work 7e49dbc: Docker conserva la salvedad que empieza en otro renglón', 'Docker es deseable.', 'Docker es deseable.',
        'por_confirmar', 'No tengo Docker;\r\nsalvo lo básico;\r\nno tengo Redis.'],
    ['Work 7e49dbc: Docker no hereda la salvedad de una lista con otra negación posterior', 'Docker es deseable.', 'Docker es deseable.',
        'ausencia_estructurada_individual', 'No tengo Docker ni Redis, salvo lo básico; no tengo SQL.'],
    ['Work 7e49dbc: la salvedad anterior contradice parte del grupo con ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar', 'No tengo Docker, salvo lo básico; no tengo Redis.', 'Docker y Redis'],
    ['Work 7e49dbc: un punto conserva la salvedad anterior con ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar', 'No tengo Docker, salvo lo básico. No tengo Redis.', 'Docker y Redis'],
    ['Work 7e49dbc: la salvedad nominal conserva su alcance con ausencias estructuradas', 'Docker y Redis son deseables.',
        'Docker y Redis son deseables.', 'por_confirmar', 'No tengo Docker, salvo lo básico de Docker; no tengo Redis.', 'Docker y Redis'],
    ['Work 7e49dbc: Redis no hereda la salvedad singular anterior', 'Redis es deseable.', 'Redis es deseable.',
        'ausencia_estructurada_individual', 'No tengo Docker, salvo lo básico; no tengo Redis.', 'Redis'],
    ['Work d9cad02: conserva cita literal de Redis tras inciso de Docker', 'Redis es deseable.', 'Redis es deseable.',
        'ausencia_literal_work', 'No tengo Docker, salvo lo básico; no tengo Redis.', 'Redis'],
    ['Work d9cad02: conserva cita literal de Redis en el renglón siguiente', 'Redis es deseable.', 'Redis es deseable.',
        'ausencia_literal_work', 'No tengo Docker, salvo lo básico;\nno tengo Redis.', 'Redis'],
    ['Recheck 3fb0c42: no reemplaza cita literal de Redis ya acreditada', 'Redis es deseable.', 'Redis es deseable.',
        'ausencia_literal_work_sin_punto', 'No tengo Docker, salvo lo básico de Docker; no tengo Redis.', 'Redis'],
    ['Work d9cad02: segunda salvedad propia de Redis con dato estructurado', 'Redis es deseable.', 'Redis es deseable.',
        'por_confirmar', 'No tengo Docker, salvo lo básico; no tengo Redis, salvo lo básico.', 'Redis'],
    ['Work d9cad02: segunda salvedad propia de Redis tras CRLF con dato estructurado', 'Redis es deseable.', 'Redis es deseable.',
        'por_confirmar', 'No tengo Docker, salvo lo básico;\r\nno tengo Redis, salvo lo básico.', 'Redis'],
    ['Work d9cad02: el punto entre salvedades conserva la duda de Redis con dato estructurado', 'Redis es deseable.', 'Redis es deseable.',
        'por_confirmar', 'No tengo Docker, salvo lo básico. No tengo Redis, salvo lo básico.', 'Redis'],
    ['Codex ni: conserva la salvedad exclusiva de Redis', 'Docker es deseable.', 'Docker es deseable.', 'ausencia_con_ni',
        'No tengo Docker ni Redis, salvo lo básico de Redis.'],
    ['Recheck: salvedad sin alcance tras dos negaciones', 'Docker es deseable.', 'Docker es deseable.', 'por_confirmar',
        'No tengo Docker, no tengo Redis, salvo lo básico.'],
])('#134: conserva el desglose en evaluación nueva y hit (%s)', async (caso, descripcion, cita, grupo, limitaciones = '', requisitoEvaluado = '') => {
    const { oferta134, cumplido } = datosDeseables134();
    const entrada = { ...oferta134, descripcion: `${cumplido.evidencia_oferta}\n${descripcion}` };
    const evidencia = grupo === 'ausencia' ? 'No tengo conocimientos de Docker.' : '';
    const ausenciaLiteral = grupo === 'ausencia_rotulo' ? 'No tengo conocimientos de Docker.' : 'No tengo experiencia con Docker.';
    if (caso === 'Work: perfil contradictorio') fila.perfil_profesional = 'Tengo experiencia con Docker.';
    if (caso === 'Work: perfil contradictorio' || ['ausencia_literal', 'ausencia_rotulo'].includes(grupo)) {
        fila.limitaciones_explicitas = ausenciaLiteral;
    }
    if (caso === 'Codex: ausencia literal de otra capacidad') fila.limitaciones_explicitas = 'No tengo conocimientos de Docker Compose.';
    if (caso === 'Recheck: una excepción tras la coma no acredita ausencia') {
        fila.perfil_profesional = 'No tengo conocimientos de Docker, salvo lo básico.';
    }
    if (grupo === 'ausencia_coordinada') fila.limitaciones_explicitas = 'No tengo Docker, no tengo Redis.';
    if (caso === 'Recheck: salvedad compartida tras dos negaciones') {
        fila.limitaciones_explicitas = 'No tengo Docker, no tengo Redis, salvo lo básico de ambas tecnologías.';
    }
    if (caso === 'Recheck: salvedad explícita de la otra capacidad') {
        fila.limitaciones_explicitas = 'No tengo Docker, no tengo Redis, salvo lo básico de Redis.';
    }
    if (limitaciones) fila.limitaciones_explicitas = limitaciones;
    if (caso === 'Work 160a046: nombre compuesto exacto del perfil no es un calificador') {
        fila.conocimientos_ausentes = ['SQL Server'];
    }
    if (grupo === 'ausencia_grupo_estructurada' || caso.endsWith('ausencias estructuradas')
        || caso === 'Codex efa3615: una ausencia contradicha no acredita el grupo') {
        fila.conocimientos_ausentes = ['Docker', 'Redis'];
    }
    if (['Codex efa3615: ausencia estructurada parcial no acredita el grupo', 'Work 1a469c9: preposición repetida con una sola ausencia'].includes(caso)) {
        fila.conocimientos_ausentes = ['Docker'];
    }
    if (/^(?:Codex (?:0e1e4d1|4fe2924):|Work 7e49dbc: Docker)/.test(caso)) fila.conocimientos_ausentes = ['Docker'];
    if (/^(?:Recheck 89ececb:|Codex 16f1ffb:|Work 7e49dbc: Redis)/.test(caso) || caso.endsWith('con dato estructurado')) {
        fila.conocimientos_ausentes = ['Redis'];
    }
    if (caso === 'Recheck 79fe0c7: la salvedad de Redis contradice su ausencia estructurada') fila.conocimientos_ausentes = ['Redis'];
    if (caso === 'Codex efa3615: una ausencia contradicha no acredita el grupo') fila.perfil_profesional = 'Tengo experiencia con Redis.';
    if (caso === 'Work 1a469c9: conocimientos básicos contradicen ausencias estructuradas') fila.perfil_profesional = 'Tengo conocimientos básicos de Docker.';
    if (evidencia) fila.tecnologias_detalle = [
        { nombre: 'TypeScript', nivel: 'basico', evidencia: 'TypeScript' },
        { nombre: 'Docker', nivel: 'ninguno', evidencia },
    ];
    if (grupo === 'ausencia_grupo_detalle' || caso === 'Work 1a469c9: salvedad compartida ante niveles ninguno') fila.tecnologias_detalle = [
        { nombre: 'TypeScript', nivel: 'basico', evidencia: 'TypeScript' },
        { nombre: 'Docker', nivel: 'ninguno', evidencia: '' },
        { nombre: 'Redis', nivel: 'ninguno', evidencia: '' },
    ];
    const requisito = requisitoEvaluado || (caso === 'Work: perfil contradictorio' || grupo === 'ausencia_literal' ? 'Experiencia con Docker' : 'Docker');
    const deseable = { requisito, tipo: 'deseable', evidencia_oferta: cita,
        evidencia_perfil: { ausencia_literal_work: 'no tengo Redis.', ausencia_literal_work_sin_punto: 'no tengo Redis' }[grupo] ?? evidencia,
        explicacion: grupo === 'ausencia_literal_work_sin_punto' ? 'El proveedor declara ausencia.' : 'Según el proveedor.' };
    const razon = 'Afinidad técnica en el umbral.';
    const dudas = caso === 'Work: duplicado con evidencia inventada' ? [{ ...deseable, evidencia_perfil: 'No tengo Docker.' }] : [];
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 60, razon, explicacion: {
        cumplidos: [cumplido], no_cumplidos: [deseable], por_confirmar: dudas, exclusiones: [],
    } }));
    const fresco = await servicio.evaluarOferta(entrada, undefined, undefined, fila);
    const almacenado = structuredClone([...registros.values()]);
    const releido = await servicio.evaluarOferta(entrada, undefined, undefined, fila);

    const evidenciaConfirmada = {
        ausencia: 'Docker: nivel ninguno', ausencia_coordinada: 'No tengo Docker', ausencia_con_ni: limitaciones,
        ausencia_literal: ausenciaLiteral, ausencia_rotulo: ausenciaLiteral, ausencia_estructurada_individual: requisito,
        ausencia_grupo_estructurada: 'Docker\nRedis', ausencia_grupo_detalle: 'Docker: nivel ninguno\nRedis: nivel ninguno',
    }[grupo];
    expect(fresco).toMatchObject({ match: true, porcentaje: 60, razon, explicacion: {
        cumplidos: [cumplido], exclusiones: [],
        no_cumplidos: grupo === 'por_confirmar' ? [] : [evidenciaConfirmada
            ? { ...deseable, evidencia_perfil: evidenciaConfirmada, explicacion: 'Ausencia confirmada en el perfil.' } : deseable],
        por_confirmar: grupo === 'por_confirmar'
            ? [{ ...deseable, explicacion: 'Deseable sin evidencia confirmada en el perfil.' }] : [],
    } });
    expect(fresco.pendiente).not.toBe(true);
    expect(fresco.error).toBeUndefined();
    expect(releido).toEqual(fresco);
    expect(almacenado).toEqual([fresco]);
    expect([...registros.values()]).toEqual(almacenado);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});
