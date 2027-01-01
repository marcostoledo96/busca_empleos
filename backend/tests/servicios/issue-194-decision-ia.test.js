'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({
    ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn(),
}));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({ crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn() }));

const { casos194 } = require('../fixtures/rubrica-decision-194');
const { consultarDeepSeek } = require('../../src/config/deepseek');
const pool = require('../../src/config/base-datos');
const preferencias = require('../../src/modelos/preferencia');
const cache = require('../../src/modelos/evaluacion-cache');
const servicio = require('../../src/servicios/servicio-evaluacion');
const { obtenerOferta } = require('../../src/controladores/controlador-ofertas');
const { obtenerOfertasConErrores } = require('../../src/modelos/oferta');
const { construirIdentidadEvaluacion } = require('../../src/servicios/evaluacion/identidad-evaluacion');

const perfilBase = { stack_tecnologico: ['JavaScript'], anios_experiencia_reales: 1, zonas_preferidas: ['Tigre'] };
const ofertaBase = {
    id: 194, titulo: 'Desarrollo Jr', modalidad: 'remoto', plataforma: 'linkedin', estado_evaluacion: 'pendiente',
    descripcion: 'JavaScript obligatorio.', descripcion_completitud: 'completa',
};
const aprobar = (o, r = 'JavaScript') => ({ m: true, p: 25, r, o, c: ['stack_tecnologico', r] });
const politica = (r, o) => ({ m: false, p: 90, r, o, c: null });
const ausencia = r => ({ m: false, p: 90, r, o: `${r} ${r === 'Oracle' ? 'es obligatorio para el puesto.' : 'obligatorio.'}`, c: ['conocimientos_ausentes', r] });
const sinAviso = { m: null, r: 'aviso' };
const sinPerfil = { m: null, r: 'perfil' };
const respuestas = {
    'java-obligatorio': politica('Java', 'Java es obligatorio para el puesto.'),
    'javascript-obligatorio': aprobar('JavaScript obligatorio para el puesto.'),
    'java-deseable': aprobar('JavaScript obligatorio.'),
    'java-alternativa': aprobar('Java or JavaScript is required.'),
    'senior-real': politica('Senior', 'Se requiere un Desarrollador Senior.'),
    'senior-mentoria': aprobar('JavaScript obligatorio.'),
    'anios-obligatorios': { m: false, p: 90, r: 'años de experiencia laboral formal', o: 'Mínimo 5 años de experiencia laboral formal excluyentes.', c: ['anios_experiencia_reales', '1'] },
    'anios-ideales': aprobar('JavaScript required.'),
    'ingles-obligatorio': politica('English', 'English required for this position.'),
    'aviso-en-ingles': aprobar('JavaScript required for this position.'),
    'oracle-ausente': ausencia('Oracle'), 'oracle-desconocido': sinPerfil,
    'oracle-presente': aprobar('Oracle es obligatorio para el puesto.', 'Oracle'),
    'flutter-ausente': ausencia('Flutter'), 'flutter-presente': aprobar('Flutter obligatorio.', 'Flutter'), 'flutter-desconocido': sinPerfil,
    parcial: sinAviso, benavidez: aprobar('JavaScript obligatorio.'), 'benavidez-sin-tilde': aprobar('JavaScript obligatorio.'),
    pacheco: aprobar('JavaScript obligatorio.'), torcuato: aprobar('JavaScript obligatorio.'), 'el-talar': aprobar('JavaScript obligatorio.'),
    'asistencia-hibrida': aprobar('JavaScript obligatorio.'),
    'sedes-alternativas': aprobar('JavaScript obligatorio.'), homonimo: politica('Florida, USA', 'Florida, USA'),
    'lugar-desconocido': sinAviso, 'conflicto-modalidad': sinAviso, 'sede-no-residencia': aprobar('JavaScript obligatorio.'),
    'residencia-explicita': politica('Chile', 'Solo residentes en Chile.'), 'residencia-desconocida': sinPerfil,
};

beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    preferencias.obtenerPreferencias.mockResolvedValue(perfilBase);
});
afterEach(() => jest.restoreAllMocks());

function etiqueta(resultado) {
    if (resultado.error) return 'fallo_tecnico';
    if (resultado.perfil_por_confirmar) return 'perfil_por_confirmar';
    if (resultado.aviso_insuficiente) return 'aviso_insuficiente';
    return resultado.match ? 'aprobada' : 'rechazada';
}

test.each(casos194.map(([id, descripcion, esperado, perfil = {}, extras = {}]) => [id, descripcion, esperado, perfil, extras]))(
    '%s conserva la etiqueta registrada y consulta una vez',
    async (id, descripcion, esperado, perfil, extras) => {
        consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuestas[id]));
        const resultado = await servicio.evaluarOferta({ ...ofertaBase, descripcion, ...extras }, null, null, { ...perfilBase, ...perfil });
        expect({ etiqueta: etiqueta(resultado), intentos: consultarDeepSeek.mock.calls.length }).toEqual({ etiqueta: esperado, intentos: 1 });
        expect(resultado.porcentaje).toBe(respuestas[id].p ?? null);
        if (id === 'conflicto-modalidad') {
            expect(resultado.explicacion.por_confirmar).toEqual(expect.arrayContaining([expect.objectContaining({ requisito: 'Conflicto de modalidad' })]));
        }
        expect(cache.guardarCache).not.toHaveBeenCalled();
    }
);

test('los requisitos adicionales solos permiten decidir; título solo no consulta ni inventa rechazo', async () => {
    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(aprobar('JavaScript obligatorio.')));
    const sinCuerpo = { ...ofertaBase, descripcion: '' };
    const apta = await servicio.evaluarOferta({ ...sinCuerpo, datos_crudos: { requisitos: ['JavaScript obligatorio.'] } }, null, null, perfilBase);
    const insuficiente = await servicio.evaluarOferta({ ...sinCuerpo, titulo: 'Desarrollador Java Senior' }, null, null, perfilBase);
    expect(apta).toMatchObject({ match: true, porcentaje: 25 });
    expect(insuficiente).toMatchObject({ match: null, aviso_insuficiente: true, porcentaje: null, firma_criterios_evaluacion: null });
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(pool.query).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test.each([
    { descripcion: 'Trabajo presencial en Tigre. JavaScript obligatorio.' },
    { descripcion: 'La vacante se desempeña presencialmente en Tigre. JavaScript obligatorio.' },
    { datos_crudos: { requirements: ['Presencial en Tigre.'] } },
])('el conflicto de sede permanece visible si no se resuelve: %j', async extras => {
    const oferta = { ...ofertaBase, modalidad: 'presencial', ubicacion: 'Córdoba', ...extras };
    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(sinAviso));
    const resultado = await servicio.evaluarOferta(oferta, null, null, perfilBase);
    expect(resultado).toMatchObject({
        match: null, aviso_insuficiente: true, porcentaje: null,
        explicacion: { por_confirmar: expect.arrayContaining([expect.objectContaining({ requisito: 'Conflicto de ubicación' })]) },
    });
    expect(consultarDeepSeek.mock.lastCall[1]).toContain('Conflicto de ubicación');
});

test.each([
    ['rechazo sin desglose', false, null],
    ['rechazo con ítem vacío', false, {}],
    ['aprobación sin desglose', true, null],
])('la firma vigente no vuelve reutilizable %s', async (_caso, match, item) => {
    const firma = construirIdentidadEvaluacion(ofertaBase, perfilBase).firma_criterios_evaluacion;
    const fila = item
        ? { match, porcentaje: 75, razon: 'Incompleta', firma_criterios_evaluacion: firma, explicacion: { no_cumplidos: [item] } }
        : { match, porcentaje: 75, razon: 'Sin desglose', firma_criterios_evaluacion: firma };
    cache.buscarCache.mockResolvedValueOnce(fila);
    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(aprobar(ofertaBase.descripcion)));
    const eventos = jest.fn();
    const resultado = await servicio.evaluarOferta(ofertaBase, null, null, perfilBase, { alRegistrarEventoOferta: eventos });
    expect(resultado).toMatchObject({
        match: true, porcentaje: 25, razon: 'JavaScript',
        firma_criterios_evaluacion: firma,
        explicacion: { cumplidos: [{ requisito: 'JavaScript', tipo: 'obligatorio', evidencia_oferta: ofertaBase.descripcion, evidencia_perfil: 'JavaScript', explicacion: 'JavaScript' }] },
    });
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(eventos.mock.calls.map(([evento]) => evento.via)).toEqual(['deepseek']);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
});

test('una selección forzada consulta y una caché con veto local es un miss', async () => {
    const { construirItemExclusion } = require('../../src/servicios/evaluacion/reglas-exclusion');
    const firma = construirIdentidadEvaluacion(ofertaBase, perfilBase).firma_criterios_evaluacion;
    const itemVeto = construirItemExclusion('java', { patron: 'java', evidencia: 'Java' }, {});
    cache.buscarCache.mockResolvedValue({
        match: false, porcentaje: 0, razon: 'Veto local antiguo', firma_criterios_evaluacion: firma,
        explicacion: { exclusiones: [itemVeto] },
    });
    consultarDeepSeek.mockResolvedValue(JSON.stringify(aprobar('JavaScript obligatorio.')));
    await expect(servicio.evaluarOferta(ofertaBase, null, null, perfilBase)).resolves.toMatchObject({ match: true, porcentaje: 25 });
    await expect(servicio.evaluarOferta(ofertaBase, null, null, perfilBase, { forzar: true })).resolves.toMatchObject({ match: true, porcentaje: 25 });
    expect(cache.buscarCache).toHaveBeenCalledTimes(1);
    expect(consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test.each([
    [{}, aprobar('JavaScript obligatorio.')],
    [{ modalidad: 'presencial', ubicacion: 'Córdoba' }, politica('Córdoba', 'Córdoba')],
    [{
        estado_evaluacion: 'aprobada', porcentaje_match: 25, fecha_evaluacion: '2026-01-01',
        razon_evaluacion: 'Decisión previa', firma_criterios_evaluacion: 'a'.repeat(64),
        explicacion_evaluacion: { decision_binaria: true }, estado_postulacion: 'cv_enviado', nota_postulacion: 'Prueba',
    }, sinAviso],
])('separa las guardas CAS de RETURNING: %j', async (extras, respuesta) => {
    const oferta = { ...ofertaBase, datos_crudos: {}, ...extras };
    pool.query.mockResolvedValue({ rows: [oferta] });
    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuesta));
    const resumen = await servicio.evaluarOfertasPendientes([oferta], undefined, { forzar: true });
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(resumen.errores).toBe(0);
    const consultas = pool.query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE ofertas'));
    expect(consultas).toHaveLength(1);
    expect(consultas[0][0]).toMatch(/::jsonb\s+RETURNING \*/);
});

test('una aprobación no se aplica si la modalidad cambia mientras DeepSeek está consultando', async () => {
    const oferta = { ...ofertaBase, modalidad: null, datos_crudos: null };
    pool.query.mockImplementation(async (sql, params) => {
        const guardaModalidad = /modalidad IS NOT DISTINCT FROM \$(\d+)/.exec(sql);
        return guardaModalidad && params[Number(guardaModalidad[1]) - 1] !== 'presencial'
            ? { rows: [] }
            : { rows: [{ ...oferta, modalidad: 'presencial', estado_evaluacion: 'aprobada' }] };
    });
    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(aprobar('JavaScript obligatorio.')));
    const resumen = await servicio.evaluarOfertasPendientes([oferta]);
    expect(resumen).toMatchObject({ errores: 0, aprobadas: 0, supersedidas: 1 });
    expect(resumen.detalle).toEqual([expect.objectContaining({ id: oferta.id, estado: 'supersedida_concurrencia', error: false })]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('una sede modificada en vuelo invalida la escritura por CAS y no renueva la caché', async () => {
    const oferta = { ...ofertaBase, ubicacion: 'Córdoba', modalidad: 'presencial', datos_crudos: {} };
    const vigente = { ...oferta, ubicacion: 'Tigre' };
    pool.query.mockImplementation(async (sql, params) => {
        const guardaSede = /ubicacion IS NOT DISTINCT FROM \$(\d+)/.exec(sql);
        return guardaSede && params[Number(guardaSede[1]) - 1] !== vigente.ubicacion
            ? { rows: [] }
            : { rows: [{ ...vigente, estado_evaluacion: 'rechazada' }] };
    });
    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(politica('Córdoba', 'Córdoba')));
    const resumen = await servicio.evaluarOfertasPendientes([oferta]);
    expect(resumen).toMatchObject({ errores: 0, rechazadas: 0, supersedidas: 1 });
    expect(resumen.detalle).toEqual([expect.objectContaining({ id: oferta.id, estado: 'supersedida_concurrencia', error: false })]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('un dato personal desconocido conserva una decisión previa, no se expone como error ni se reintenta', async () => {
    const previa = {
        ...ofertaBase, estado_evaluacion: 'aprobada', porcentaje_match: 25, razon_evaluacion: 'Decisión previa',
        firma_criterios_evaluacion: 'a'.repeat(64), fecha_evaluacion: '2026-01-01', estado_postulacion: 'postulado', nota_postulacion: 'Nota sintética',
        explicacion_evaluacion: { decision_binaria: true }, evaluacion_error_mensaje: null,
    };
    let persistida;
    pool.query.mockImplementation(async (sql, params) => {
        if (sql.startsWith('UPDATE ofertas SET evaluacion_error_mensaje = $1')) {
            persistida = { ...previa, evaluacion_error_mensaje: params[0] };
            return { rows: [persistida] };
        }
        return { rows: persistida ? [persistida] : [] };
    });
    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(sinPerfil));
    const resumen = await servicio.evaluarOfertasPendientes([previa], undefined, { forzar: true });
    expect(resumen).toMatchObject({ errores: 0, aprobadas: 0, rechazadas: 0 });
    expect(servicio.obtenerProgresoEvaluacion().metricas_lote).toMatchObject({ avisos_insuficientes: 0, decisiones_validas: 0 });
    expect(resumen.detalle).toEqual([expect.objectContaining({
        estado: 'aprobada', error: false, ultimo_intento_evaluacion: 'perfil_por_confirmar',
    })]);
    expect(persistida).toEqual({ ...previa, evaluacion_error_mensaje: 'PERFIL_POR_CONFIRMAR' });
    expect(cache.guardarCache).not.toHaveBeenCalled();
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await obtenerOferta({ params: { id: '194' } }, res);
    const [{ datos: publicada }] = res.json.mock.calls[0];
    expect(publicada).toMatchObject({
        situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: 'perfil_por_confirmar',
        evaluacion_error_mensaje: null, porcentaje_match: 25, razon_evaluacion: 'Decisión previa', estado_postulacion: 'postulado', nota_postulacion: 'Nota sintética',
    });
    expect(JSON.stringify(publicada)).not.toContain('PERFIL_POR_CONFIRMAR');
    pool.query.mockResolvedValueOnce({ rows: [] });
    expect(await obtenerOfertasConErrores()).toEqual([]);
    const [sql, params] = pool.query.mock.calls.at(-1);
    expect(`${sql} ${params}`).toContain('PERFIL_POR_CONFIRMAR');
});
