'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({
    obtenerOfertasPendientes: jest.fn(), actualizarEvaluacion: jest.fn(), registrarErrorEvaluacion: jest.fn(),
}));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({
    crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn(),
}));

const entornoOriginal = process.env;
process.env = { ...entornoOriginal, DEEPSEEK_API_KEY: 'clave-sintetica-196' };
const servicio = require('../../src/servicios/servicio-evaluacion');
process.env = entornoOriginal;
const ofertas = require('../../src/modelos/oferta');
const preferencias = require('../../src/modelos/preferencia');
const cache = require('../../src/modelos/evaluacion-cache');
const lotes = require('../../src/modelos/evaluacion-lote');
const { construirEntradaOferta, construirIdentidadEvaluacion, crearHash } = require('../../src/servicios/evaluacion/identidad-evaluacion');
const { obtenerSituacionEvaluacion } = require('../../src/servicios/evaluacion/situacion-evaluacion');
const { normalizarOfertaLinkedin } = require('../../src/servicios/servicio-normalizacion');
const { crearProveedores } = require('../helpers/issue-57-proveedores');
const { ofertaLinkedin } = require('../helpers/issue-57-entorno');

const PERFIL = {
    stack_tecnologico: ['TypeScript', 'C#'], conocimientos_ausentes: ['PHP'], nivel_real_seniority: 'Junior',
    perfil_profesional: 'No usé PHP. Implementé pruebas en TypeScript.',
    zonas_preferidas: ['CABA'], usar_prompt_personalizado: true, prompt_personalizado: 'Kotlin no es un hecho confirmado.',
};
const OFERTA = {
    id: 196, titulo: 'Desarrollo Junior', descripcion: 'TypeScript y C# para desarrollar aplicaciones.',
    modalidad: 'remoto', descripcion_modificada_en: '2026-01-01', estado_evaluacion: 'pendiente',
};
const OFERTA_PHP = { ...OFERTA, descripcion: 'PHP obligatorio para desarrollar aplicaciones.' };
const APROBACION = { m: true, p: 25, r: 'TypeScript', o: OFERTA.descripcion, c: ['stack_tecnologico', 'TypeScript'] };
const RECHAZO = { m: false, p: 90, r: 'PHP', o: OFERTA_PHP.descripcion, c: ['conocimientos_ausentes', 'PHP'] };
const INSUFICIENTE = { m: null, r: 'aviso' };

function guardiaOferta(oferta) {
    return [oferta.descripcion, oferta.descripcion_modificada_en, ...(oferta.datos_crudos === undefined ? [] : [undefined, {
        requirements: oferta.datos_crudos?.requirements, requisitos: oferta.datos_crudos?.requisitos,
        geografia: { titulo: oferta.titulo, ubicacion: oferta.ubicacion, modalidad: oferta.modalidad,
            residencia: oferta.datos_crudos?.candidate_required_location,
            metadatoModalidad: oferta.datos_crudos?.normalizacion_modalidad?.metadatos },
    }])];
}

function legado(actual, lista, motivo) {
    const item = { requisito: actual.r, tipo: 'obligatorio', evidencia_oferta: actual.o,
        evidencia_perfil: actual.c?.[1] || '', explicacion: motivo };
    return { match: actual.m, porcentaje: actual.p, razon: motivo,
        explicacion: { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [], [lista]: [item] } };
}

// Etiquetas fijadas antes de cambiar el código: v32 y el candidato deben decidir igual.
const COMPARACION = [
    { oferta: OFERTA, actual: APROBACION, anterior: legado(APROBACION, 'cumplidos', 'TypeScript acreditado para el trabajo.'), estado: 'aprobada', puntaje: 25 },
    { oferta: OFERTA_PHP, actual: RECHAZO, anterior: legado(RECHAZO, 'exclusiones', 'El aviso exige PHP y el perfil declara no conocerlo.'), estado: 'rechazada', puntaje: 90 },
    { oferta: { ...OFERTA, descripcion: 'Sumate al equipo.' }, actual: INSUFICIENTE,
        anterior: { match: false, porcentaje: 0, razon: 'Faltan datos concretos.', explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [],
            por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '', explicacion: 'Faltan datos concretos.' }] } },
        estado: 'pendiente', puntaje: null },
];

function http(texto) {
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({
        model: 'deepseek-flash', choices: [{ finish_reason: 'stop', message: { content: typeof texto === 'string' ? texto : JSON.stringify(texto) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 5 } },
    }) };
}

let fetchSimulado;
let almacen;
beforeEach(() => {
    jest.resetAllMocks();
    fetchSimulado = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Transporte no previsto por el doble'));
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    servicio._resetearEstadoInterno();
    almacen = new Map();
    cache.buscarCache.mockImplementation(async (...clave) => almacen.get(JSON.stringify(clave)) ?? null);
    cache.guardarCache.mockImplementation(async (...args) => almacen.set(JSON.stringify(args.slice(0, 3)), args[3]));
    lotes.crearLote.mockResolvedValue({ id: 196 });
    lotes.finalizarLote.mockResolvedValue({ estado: 'completado' });
    preferencias.obtenerPreferencias.mockResolvedValue(PERFIL);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([OFERTA]);
    ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, porcentaje, error, _prioridad, firma, explicacion) => ({
        id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje, evaluacion_error_mensaje: error,
        firma_criterios_evaluacion: firma, explicacion_evaluacion: explicacion, fecha_evaluacion: '2026-01-02',
    }));
});
afterEach(() => jest.restoreAllMocks());

test('compara las etiquetas con dobles equivalentes y mide únicamente el contenido sintético', async () => {
    let anterior = 0;
    let candidato = 0;
    const observados = [];
    for (const caso of COMPARACION) {
        anterior += Buffer.byteLength(JSON.stringify(caso.anterior));
        candidato += Buffer.byteLength(JSON.stringify(caso.actual));
        fetchSimulado.mockImplementationOnce(async (_url, req) => {
            const body = JSON.parse(req.body);
            const compacto = body.messages[0].content.includes('Contrato compacto de evaluación');
            observados.push({ compacto, maxTokens: body.max_tokens, modelo: body.model });
            return http(compacto ? caso.actual : caso.anterior);
        });
        const lote = await servicio.evaluarOfertasPendientes([caso.oferta]);
        expect(lote.detalle).toEqual([expect.objectContaining({ estado: caso.estado, error: false })]);
        expect(ofertas.actualizarEvaluacion.mock.lastCall[3]).toBe(caso.puntaje);
    }
    console.info(`Comparación sintética (3 respuestas, estimador ceil(bytes/4)): v32 ${anterior} bytes / ${Math.ceil(anterior / 4)} tokens; candidato ${candidato} bytes / ${Math.ceil(candidato / 4)} tokens.`);
    expect(candidato).toBeLessThan(anterior);
    expect(observados).toEqual(COMPARACION.map(() => ({ compacto: true, maxTokens: 8192, modelo: 'deepseek-flash' })));
    expect(cache.guardarCache).toHaveBeenCalledTimes(2);
});

test.each([
    ['JSON legado válido', COMPARACION[0].anterior],
    ['puntaje de texto', { ...APROBACION, p: '25' }],
    ['puntaje fraccionario', { ...APROBACION, p: 25.5 }],
    ['puntaje negativo', { ...APROBACION, p: -1 }],
    ['puntaje fuera de rango', { ...APROBACION, p: 101 }],
    ['veredicto no booleano', { ...APROBACION, m: 'true' }],
    ['clave desconocida', { ...APROBACION, explicacion: {} }],
    ['aviso inventado', { ...APROBACION, o: 'TypeScript obligatorio' }],
    ['perfil inventado', { ...APROBACION, c: ['stack_tecnologico', 'TypeScript intermedio'] }],
    ['perfil sin evidencia', { ...APROBACION, c: null }],
    ['preferencia no acreditada', { ...APROBACION, c: ['zonas_preferidas', 'CABA'] }],
    ['perfil contradicho por la propia cita', { ...RECHAZO, m: true, c: ['perfil_profesional', 'No usé PHP.'] }],
    ['cumplimiento de ausencia declarada', { ...RECHAZO, m: true }],
    ['rechazo contradicho por stack acreditado', { ...APROBACION, m: false }],
    ['motivo no respaldado', { ...APROBACION, r: 'Tiene un título terciario' }],
    ['motivo extenso', { ...APROBACION, r: 'TypeScript '.repeat(20).trim() }],
    ['motivo genérico sin capacidad', { ...APROBACION, r: 'aplicaciones' }],
    ['no-veredicto con puntaje', { ...INSUFICIENTE, p: 40 }],
    ['reemplazo de clave duplicada', JSON.stringify(APROBACION).replace('"m":true', '"m":false,"m":true')],
    ['rechazo sin perfil ajeno al alcance del rol', { ...RECHAZO, c: null }],
    ['segmento de una tecnología distinta', { ...APROBACION, r: 'C', c: ['stack_tecnologico', 'C#'] }],
])('%s no fabrica decisión, firma, caché, reintento ni contador de aprobadas o rechazadas', async (_caso, respuesta) => {
    const oferta = respuesta.o === OFERTA_PHP.descripcion ? OFERTA_PHP : OFERTA;
    fetchSimulado.mockResolvedValueOnce(http(respuesta));
    const lote = await servicio.evaluarOfertasPendientes([oferta]);
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(lote).toMatchObject({ aprobadas: 0, rechazadas: 0, errores: 1, supersedidas: 0, metricas_lote: {
        decisiones_validas: 0, avisos_insuficientes: 0, intentos_http: 1,
        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
        uso_disponible: { tokens_entrada: 100, tokens_salida: 20, tokens_razonamiento: 5 },
    } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(196, 'pendiente', expect.any(String), null,
        expect.any(String), null, null, null, oferta.descripcion, oferta.descripcion_modificada_en);
    expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(almacen.size).toBe(0);
});

const ALTERNATIVA_BINARIA = 'TypeScript o PHP obligatorio.';
const APROBACION_DISYUNTIVA = { m: true, p: 0, r: 'TypeScript o PHP', o: ALTERNATIVA_BINARIA, c: ['stack_tecnologico', 'TypeScript'] };
const APROBACION_RAMA = { ...APROBACION_DISYUNTIVA, r: 'TypeScript' };
const ALTERNATIVA_MAS_PHP = `${ALTERNATIVA_BINARIA} PHP obligatorio para mantenimiento.`;
const RECHAZOS_POR_ALCANCE_SIN_RESPALDO = [
    ['desarrollo de aplicaciones', 'Desarrollador Junior', 'Buscamos Desarrollador Junior para desarrollar aplicaciones.'],
    ['QA de aplicaciones', 'Analista QA', 'Buscamos Analista QA para probar aplicaciones.'],
    ['soporte de aplicaciones', 'Soporte IT', 'Buscamos Soporte IT para atender incidentes de software.'],
    ['sector de la empresa', 'empresa industrial', 'Buscamos Analista QA para una empresa industrial.'],
    ['ocupación incidental en una vacante tecnológica', 'contador', 'Buscamos desarrollador para crear aplicaciones para un contador.'],
    ['destino nominal que sólo identifica al empleador', 'Contador', 'Buscamos Contador para la empresa de liquidación de impuestos.'],
    ['tarea nominal de desarrollo junto con reparación', 'Técnico',
        'Buscamos Técnico para la reparación de equipos y el desarrollo de aplicaciones.'],
    ['tarea nominal de QA junto con reparación', 'Técnico',
        'Buscamos Técnico para la reparación de equipos y las pruebas de aplicaciones.'],
    ['atención digital nominal junto con reparación', 'Técnico',
        'Buscamos Técnico para la reparación de equipos y la atención digital.'],
    ['hardware con soporte de aplicaciones en la misma tarea', 'Soporte de hardware', 'Soporte de hardware y aplicaciones para el puesto.'],
    ['hardware con otra tarea de soporte de aplicaciones', 'Soporte de hardware',
        'Soporte de hardware y reparación física. El cargo también da soporte de aplicaciones.', 'Soporte de hardware y reparación física.'],
    ['QA industrial describe el sector, con búsqueda de desarrollo', 'QA industrial',
        'QA industrial es el sector de la empresa. Buscamos un desarrollador de software.', 'QA industrial es el sector de la empresa.'],
    ['QA industrial describe el sector, con puesto declarado de desarrollo', 'QA industrial',
        'QA industrial es el sector de la empresa. El puesto es de desarrollo de software.', 'QA industrial es el sector de la empresa.'],
    ['QA industrial corresponde a otro equipo', 'QA industrial',
        'QA industrial es tarea de otro equipo. Buscamos desarrollador para crear aplicaciones.', 'QA industrial es tarea de otro equipo.'],
    ['reparación física junto con soporte de una aplicación web', 'Soporte de hardware',
        'Soporte de hardware y reparación física. También brinda soporte de una aplicación web.', 'Soporte de hardware y reparación física.'],
    ['hardware junto con soporte de una aplicación', 'Soporte de hardware',
        'Soporte de hardware. También brinda soporte de una aplicación.', 'Soporte de hardware.'],
    ['reparación física junto con asistencia por chat y correo', 'Soporte de hardware',
        'Soporte de hardware y reparación física. También atiende consultas por chat y correo electrónico.', 'Soporte de hardware y reparación física.'],
    ['soporte digital coordinado con reparación en la declaración del puesto', 'Técnico',
        'Buscamos Técnico para reparar hardware y brindar soporte de una aplicación.'],
    ['hardware con atención a usuarios por correo', 'Soporte de hardware',
        'Soporte de hardware. También atiende a usuarios por correo electrónico.', 'Soporte de hardware.'],
    ['hardware con atención digital explícita', 'Soporte de hardware',
        'Soporte de hardware y reparación física. También brinda atención digital.', 'Soporte de hardware y reparación física.'],
].map(([caso, r, descripcion, o = descripcion]) => [caso, descripcion, { m: false, p: 100, r, o, c: null }, PERFIL]);

const EXPERIENCIA_INGLESA_OBLIGATORIA = [
    'Experience with PHP is required.',
    'PHP experience is required.',
    'Experience in PHP is mandatory.',
];
const PERFIL_SIN_NODE = { ...PERFIL, conocimientos_ausentes: ['Node.js'] };
const EXPERIENCIA_NODE_OBLIGATORIA = ['Node.js experience is required.', 'Experience with Node.js is required.'];
const OBLIGACIONES_CON_PREDICADO = [
    'PHP es un requisito obligatorio.',
    'PHP es requisito excluyente.',
    'PHP es un requisito excluyente.',
    'PHP is required.',
    'PHP is mandatory.',
    ...EXPERIENCIA_INGLESA_OBLIGATORIA,
];

test.each([
    ...RECHAZOS_POR_ALCANCE_SIN_RESPALDO,
    ...[
        'el mantenimiento de aplicaciones', 'la instalación de software', 'la configuración de software',
        'la reparación de equipos y el mantenimiento de aplicaciones', 'la atención de consultas por chat',
        'mantener aplicaciones', 'instalar software', 'configurar software', 'atender consultas por chat',
    ].map(tarea => {
        const o = `Buscamos Técnico para ${tarea}.`;
        return [`tarea digital propia: ${tarea}`, o, { m: false, p: 0, r: 'Técnico', o, c: null }, PERFIL];
    }),
    ...[
        ['PHP obligatorio', 'PHP deseable.'],
        ['PHP obligatorio', 'No se requiere PHP.'],
        ['PHP obligatorio', 'PHP no es obligatorio.'],
        ['PHP y Docker son obligatorios', 'No se requiere PHP.'],
        ['PHP obligatorio', 'Deseables: PHP.'],
        ['PHP obligatorio', 'Deseables:\n- PHP'],
    ].flatMap(([obligacion, otraClausula]) => {
        const o = `${obligacion}. ${otraClausula}`;
        return [obligacion, `${obligacion}.`].map(r => [`PHP cambia de condición pese al motivo «${r}»: ${otraClausula}`,
            o, { ...RECHAZO, r, o }, PERFIL]);
    }),
    ...[
        ['conjunción opcional', 'PHP y Docker son deseables.'],
        ['conjunción negada con predicado antepuesto', 'No se requieren PHP y Docker.'],
        ['conjunción negada con predicado pospuesto', 'PHP y Docker no son obligatorios.'],
        ['alternativa satisfecha', 'PHP o TypeScript son obligatorios.'],
        ['PHP opcional junto a otro requisito obligatorio', 'PHP deseable. TypeScript obligatorio.'],
        ['PHP negado junto a otro requisito obligatorio', 'No se requiere PHP. TypeScript obligatorio.'],
        ['experiencia inglesa negada', 'Experience with PHP is not required.'],
        ['experiencia inglesa opcional', 'PHP experience is optional.'],
        ['experiencia inglesa con alternativa satisfecha', 'Experience with PHP or TypeScript is required.'],
        ['cita ambigua con dos cláusulas de PHP', 'PHP obligatorio. PHP deseable.'],
        ['cita contradictoria con dos cláusulas de PHP', 'PHP obligatorio. No se requiere PHP.'],
        ['conjunción opcional con motivo completo', 'PHP y Docker son deseables.', true],
        ['conjunción negada con motivo completo y predicado antepuesto', 'No se requieren PHP y Docker.', true],
        ['conjunción negada con motivo completo y predicado pospuesto', 'PHP y Docker no son obligatorios.', true],
        ['alternativa satisfecha con motivo completo', 'PHP o TypeScript son obligatorios.', true],
    ].map(([caso, descripcion, motivoCompleto]) => [caso, descripcion, {
        ...RECHAZO, r: motivoCompleto ? descripcion : RECHAZO.r, o: descripcion,
    }, PERFIL]),
    ...[
        ['PHP experience is required.', 'No PHP experience is required.'],
        ['Experience with PHP is required.', 'No experience with PHP is required.'],
        ['PHP experience is required.', 'No prior PHP experience is required.'],
        ['Experience with PHP is required.', 'No experience with PHP or Docker is required.'],
    ].flatMap(([afirmada, negada]) => {
        const o = `${afirmada} ${negada}`;
        return ['PHP', afirmada].map(r => [`la negación inicial contradice «${r}»: ${negada}`, o, { ...RECHAZO, r, o }, PERFIL]);
    }),
    ...[
        'No PHP experience is required.', 'No experience with PHP is required.', 'No prior PHP experience is required.',
    ].map(o => [`negación inicial como motivo completo: ${o}`, o, { ...RECHAZO, r: o, o }, PERFIL]),
    ...EXPERIENCIA_NODE_OBLIGATORIA.map(clausula => [`la ausencia explícita de Node.js contradice la aprobación: ${clausula}`,
        `${clausula} ${OFERTA.descripcion}`, APROBACION, PERFIL_SIN_NODE]),
    ['Node.js negado no acredita un rechazo por experiencia', 'Node.js experience is required. No Node.js experience is required.', {
        ...RECHAZO, r: 'Node.js', o: 'Node.js experience is required. No Node.js experience is required.', c: ['conocimientos_ausentes', 'Node.js'],
    }, PERFIL_SIN_NODE],
    ['TypeScript negado no acredita la aprobación', 'No prior TypeScript experience is required.', {
        ...APROBACION, o: 'No prior TypeScript experience is required.',
    }, PERFIL],
    ...OBLIGACIONES_CON_PREDICADO.flatMap(clausula => [APROBACION_RAMA, APROBACION_DISYUNTIVA].map(respuesta =>
        [`${clausula} con motivo «${respuesta.r}»`, `${ALTERNATIVA_BINARIA} ${clausula}`, respuesta, PERFIL])),
    ['invitación genérica', 'Sumate al equipo.', { m: false, p: 100, r: 'equipo', o: 'Sumate al equipo.', c: null }, PERFIL],
    ['ocupación de otra persona', 'Nuestro equipo tiene un Contador.', { m: false, p: 100, r: 'Contador', o: 'Nuestro equipo tiene un Contador.', c: null }, PERFIL],
    ['alcance expresamente ajeno al puesto', 'QA industrial no forma parte del puesto.', {
        m: false, p: 100, r: 'QA industrial', o: 'QA industrial no forma parte del puesto.', c: null,
    }, PERFIL],
    ['mención en el cuerpo que no declara el alcance del título', 'Si trabajaste en QA industrial, contanos tu experiencia.', {
        m: false, p: 100, r: 'QA industrial', o: 'QA industrial', c: null,
    }, PERFIL, 'QA industrial'],
    ['sin acreditar el mínimo singular', 'At least 1 year of experience in application support.', {
        m: true, p: 0, r: 'experience', o: 'At least 1 year of experience in application support.', c: ['anios_experiencia_reales', '0'],
    }, { anios_experiencia_reales: 0 }],
    ...[
        ['Soporte IT sin funciones explícitas', 'Buscamos soporte IT.'],
        ['Soporte IT con tarea ajena a la reparación física', 'Buscamos soporte IT para liquidar impuestos.'],
        ['Soporte IT con tareas propias de aplicaciones', 'Buscamos soporte IT para mantener aplicaciones.'],
        ['Soporte IT con tareas físicas y digitales', 'Buscamos soporte IT para reparar computadoras y mantener aplicaciones.'],
        ['Soporte IT con tarea digital obligatoria en la misma frase', 'Buscamos soporte IT para reparar computadoras y deberá mantener aplicaciones.'],
    ].map(([caso, o]) => [caso, o, { m: false, p: 0, r: 'soporte IT', o, c: null }, PERFIL]),
    ...[
        'El puesto incluye soporte de software.',
        'También debe instalar software.',
        'También deberá mantener aplicaciones.',
        'Sus funciones incluyen atención digital.',
        'El rol incluye soporte de aplicaciones.',
    ].flatMap(extra => {
        const inicial = 'Buscamos soporte IT para reparar computadoras.';
        const descripcion = `${inicial} ${extra}`;
        return [inicial, descripcion].map(o => [`Soporte IT mixto: ${extra} / ${o}`, descripcion,
            { m: false, p: 0, r: 'soporte IT', o, c: null }, PERFIL]);
    }),
    ...[
        ['sin práctica', 'Quiero aprender TypeScript.'],
        ['con práctica negada', 'No implementé pruebas en TypeScript.'],
        ['con requisito independiente ausente', 'Implementé pruebas en TypeScript.', ' PHP obligatorio.'],
        ['con tecnología ajena a la alternativa', 'Implementé pruebas en JavaScript.'],
    ].map(([caso, cita, extra = '']) => [`motivo de alternativa completa ${caso}`, `Se requiere PHP o TypeScript.${extra}`, {
        m: true, p: 0, r: 'PHP o TypeScript', o: 'Se requiere PHP o TypeScript.', c: ['perfil_profesional', cita],
    }, { perfil_profesional: cita, conocimientos_ausentes: ['PHP'] }]),
    ['intención sin competencia', 'TypeScript obligatorio.', {
        m: true, p: 0, r: 'TypeScript', o: 'TypeScript obligatorio.', c: ['perfil_profesional', 'Quiero aprender TypeScript.'],
    }, { perfil_profesional: 'Quiero aprender TypeScript.' }],
    ['interés presentado como hecho', 'TypeScript obligatorio.', {
        m: true, p: 0, r: 'TypeScript', o: 'TypeScript obligatorio.', c: ['perfil_profesional', 'Tengo interés en aprender TypeScript.'],
    }, { perfil_profesional: 'Tengo interés en aprender TypeScript.' }],
    ...[
        ['prosa con práctica negada', 'Soy desarrollador. No implementé pruebas en TypeScript.', 'Soy desarrollador. No implementé pruebas en TypeScript.'],
        ['práctica ajena al requisito', 'Soy desarrollador e implementé pruebas en JavaScript. Quiero aprender TypeScript.',
            'Soy desarrollador e implementé pruebas en JavaScript. Quiero aprender TypeScript.'],
        ['práctica positiva fuera de la cita', 'Soy desarrollador. Quiero aprender TypeScript. Implementé pruebas en TypeScript.',
            'Soy desarrollador. Quiero aprender TypeScript.'],
        ...[
            'Aspirante a desarrollador web junior con TypeScript.',
            'Desarrollador web junior con interés en aprender TypeScript.',
            'Desarrollador web junior sin experiencia con TypeScript.',
            'Desarrollador web junior con JavaScript, no con TypeScript.',
            'Desarrollador web junior con JavaScript y planes de usar TypeScript.',
        ].map(perfil => ['la redacción nominal no acredita práctica', perfil, perfil]),
    ].map(([caso, perfil, cita]) => [caso, 'TypeScript obligatorio.', {
        m: true, p: 0, r: 'TypeScript', o: 'TypeScript obligatorio.', c: ['perfil_profesional', cita],
    }, { perfil_profesional: perfil }]),
    ...[
        'Desarrollador web junior con planes de aprender JavaScript y TypeScript.',
        'Desarrollador web junior con JavaScript y planes de aprender Python y TypeScript.',
        'Desarrollador web junior con un equipo que usa JavaScript y TypeScript.',
        'Desarrollador web junior con planes de aprender Python, TypeScript y Angular.',
        'Desarrollador web junior con un equipo que usa Python, TypeScript y Angular.',
    ].flatMap(perfil => [perfil, 'TypeScript'].map(cita => [
        `una enumeración ajena no acredita competencia: ${cita} en ${perfil}`, 'TypeScript obligatorio.', {
            m: true, p: 0, r: 'TypeScript', o: 'TypeScript obligatorio.', c: ['perfil_profesional', cita],
        }, { perfil_profesional: perfil },
    ])),
    ...[
        ['el recorte sólo cita TypeScript desde una intención', 'Quiero aprender TypeScript. Soy analista. Implementé pruebas en TypeScript.'],
        ['el recorte sólo cita TypeScript desde una negación', 'No uso TypeScript. Soy analista. Uso TypeScript.'],
        ['el recorte repite TypeScript después de la intención en la misma proposición', 'Uso TypeScript a diario y quiero aprender TypeScript. Soy analista.'],
    ].map(([caso, perfil]) => [caso, 'TypeScript obligatorio.', {
        m: true, p: 15, r: 'TypeScript', o: 'TypeScript obligatorio.', c: ['perfil_profesional', 'TypeScript. Soy analista.'],
    }, { perfil_profesional: perfil }]),
    ['conjunción con ausencia', 'TypeScript y PHP obligatorio.', { ...APROBACION_DISYUNTIVA, r: 'TypeScript y PHP', o: 'TypeScript y PHP obligatorio.' }, PERFIL],
    ['motivo completo y obligación independiente de la misma rama', ALTERNATIVA_MAS_PHP, APROBACION_DISYUNTIVA, PERFIL],
    ['motivo corto y obligación independiente de la misma rama', ALTERNATIVA_MAS_PHP, APROBACION_RAMA, PERFIL],
    ['motivo corto y obligación independiente en una lista', `${ALTERNATIVA_BINARIA}\nRequisitos obligatorios:\n- PHP`, APROBACION_RAMA, PERFIL],
    ['motivo corto y falta en la primera rama de una conjunción obligatoria', `${ALTERNATIVA_BINARIA} PHP y TypeScript son obligatorios.`, APROBACION_RAMA, PERFIL],
    ['motivo corto y ausencia obligatoria sin disyunción', `PHP obligatorio para mantenimiento. ${OFERTA.descripcion}`,
        { ...APROBACION, p: 0 }, PERFIL],
    ['alternativa y obligación independiente de otra capacidad', `${ALTERNATIVA_BINARIA} Kubernetes obligatorio para mantenimiento.`,
        APROBACION_DISYUNTIVA, { ...PERFIL, conocimientos_ausentes: ['PHP', 'Kubernetes'] }],
])('%s no firma, no produce veredicto ni publica caché', async (_caso, descripcion, respuesta, perfil, titulo = OFERTA.titulo) => {
    const oferta = { ...OFERTA, titulo, descripcion };
    fetchSimulado.mockResolvedValueOnce(http(respuesta));
    const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
    const razon = 'DeepSeek devolvió una evaluación sin estructura o respaldo válido.';
    expect(lote).toMatchObject({ evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1, detalle: [{ estado: 'pendiente', error: true, razon }],
        metricas_lote: { decisiones_validas: 0, intentos_http: 1, fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 } } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(196, 'pendiente', razon, null, razon, null, null, null,
        descripcion, oferta.descripcion_modificada_en);
    expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(almacen.size).toBe(0);
});

test.each([
    ...[
        ['Al menos 1 año de experiencia en soporte de aplicaciones.', 'experiencia'],
        ['At least 1 year of experience in application support.', 'year'],
        ['Al menos 2 años de experiencia en soporte de aplicaciones.', 'experiencia'],
    ].map(([o, r]) => [`mínimo explícito de experiencia: ${o}`, o, { m: true, p: 0, r, o, c: ['anios_experiencia_reales', '3'] },
        { anios_experiencia_reales: 3 }, true]),
    ['alternativa completa con una rama de práctica en la prosa', 'Se requiere PHP o TypeScript.', {
        m: true, p: 0, r: 'PHP o TypeScript', o: 'Se requiere PHP o TypeScript.', c: ['perfil_profesional', 'Implementé pruebas en TypeScript.'],
    }, { perfil_profesional: 'Implementé pruebas en TypeScript.', conocimientos_ausentes: ['PHP'] }, true],
    ['motivo de alternativa completa', ALTERNATIVA_BINARIA, APROBACION_DISYUNTIVA, PERFIL],
    ['motivo de rama acreditada', ALTERNATIVA_BINARIA, APROBACION_RAMA, PERFIL],
    ['alternativa con PHP deseable', `${ALTERNATIVA_BINARIA} PHP deseable para mantenimiento.`, APROBACION_RAMA, PERFIL],
    ['alternativa con PHP negado', `${ALTERNATIVA_BINARIA} No se requiere PHP para mantenimiento.`, APROBACION_RAMA, PERFIL],
    ['predicado opcional de PHP', `${ALTERNATIVA_BINARIA} PHP es un requisito deseable.`, APROBACION_DISYUNTIVA, PERFIL],
    ['predicado inglés negado de PHP', `${ALTERNATIVA_BINARIA} PHP is not mandatory.`, APROBACION_RAMA, PERFIL],
    ['alternativa con experiencia de PHP negada al inicio', `${ALTERNATIVA_BINARIA} No prior PHP experience is required.`, APROBACION_RAMA, PERFIL],
    ['cita afirmativa tras una negación ajena', 'No prior PHP experience is required. Experience with TypeScript is required.',
        { ...APROBACION, p: 0, o: 'Experience with TypeScript is required.' }, PERFIL],
    ['experiencia de Node.js opcional', `Node.js experience is optional. ${OFERTA.descripcion}`, { ...APROBACION, p: 0 }, PERFIL_SIN_NODE],
    ['alternativa de experiencia que acredita C++', `Experience with Node.js or C++ is required. ${OFERTA.descripcion}`,
        { ...APROBACION, p: 0 }, { ...PERFIL_SIN_NODE, stack_tecnologico: [...PERFIL.stack_tecnologico, 'C++'] }],
    ['alternativa con otra disyunción satisfecha', `${ALTERNATIVA_BINARIA} Se requiere PHP o C#.`, APROBACION_RAMA, PERFIL],
    ['predicado inglés de una disyunción satisfecha', `${ALTERNATIVA_BINARIA} PHP or C# is mandatory.`, APROBACION_DISYUNTIVA, PERFIL],
    ['alternativa sin inventar la ausencia de PHP', ALTERNATIVA_MAS_PHP, APROBACION_RAMA, { stack_tecnologico: ['TypeScript'] }],
    ...[
        '', ' El puesto no incluye soporte de software.', ' También deberá evitar instalar software.',
        ' La empresa ofrece soporte de aplicaciones a otros clientes.',
    ].map(extra => {
        const o = `Buscamos soporte IT para reparar computadoras.${extra}`;
        return [`Soporte IT de alcance exclusivamente físico: ${extra.trim() || 'sin otras funciones'}`, o,
            { m: false, p: 0, r: 'soporte IT', o, c: null }, PERFIL, true];
    }),
    ['soporte exclusivamente físico', 'Soporte de hardware sin tareas de software.', {
        m: false, p: 0, r: 'Soporte de hardware', o: 'Soporte de hardware sin tareas de software.', c: null,
    }, PERFIL],
    ['soporte físico con dos tareas digitales negadas', 'Soporte de hardware sin tareas de software ni de aplicaciones.', {
        m: false, p: 0, r: 'Soporte de hardware', o: 'Soporte de hardware sin tareas de software ni de aplicaciones.', c: null,
    }, PERFIL],
    ['soporte físico con software incidental de la empresa', 'La empresa desarrolla software. Soporte de hardware y reparación física.', {
        m: false, p: 0, r: 'Soporte de hardware', o: 'Soporte de hardware y reparación física.', c: null,
    }, PERFIL],
    ['reparación con soporte digital negado en el puesto', 'Buscamos Técnico para reparar hardware y no brindar soporte de una aplicación.', {
        m: false, p: 0, r: 'Técnico', o: 'Buscamos Técnico para reparar hardware y no brindar soporte de una aplicación.', c: null,
    }, PERFIL],
    ['reparación física con software sólo como herramienta de la empresa', 'Buscamos Técnico para la reparación de equipos con el software interno de la empresa.', {
        m: false, p: 0, r: 'Técnico', o: 'Buscamos Técnico para la reparación de equipos con el software interno de la empresa.', c: null,
    }, PERFIL],
    ['QA industrial a cargo de inspección física', 'Buscamos QA industrial para inspeccionar piezas de fábrica.', {
        m: false, p: 0, r: 'QA industrial', o: 'Buscamos QA industrial para inspeccionar piezas de fábrica.', c: null,
    }, PERFIL],
    ...[
        ['TypeScript', 'Desarrollador web junior con TypeScript, Node.js y Angular.'],
        ['Node.js', 'Desarrollador web junior con TypeScript, Node.js y Angular.'],
        ['TypeScript', 'Programadora backend con experiencia en TypeScript.'],
        ['JavaScript', 'Desarrollador web junior con JavaScript y planes de aprender Python y TypeScript.'],
        ['TypeScript', 'Soy desarrollador web junior con TypeScript, Node.js y Angular.'],
    ].map(([r, cita]) => [`hecho nominal o equivalente: ${r} de ${cita}`, `${r} obligatorio.`, {
        m: true, p: 0, r, o: `${r} obligatorio.`, c: ['perfil_profesional', cita],
    }, { perfil_profesional: cita }]),
    ...[
        ['Implementé pruebas en TypeScript.', 'Implementé pruebas en TypeScript.'],
        ['Soy desarrollador. Implementé pruebas en TypeScript.', 'Soy desarrollador. Implementé pruebas en TypeScript.'],
        ['No uso TypeScript. Soy analista. Uso TypeScript a diario.', 'Soy analista. Uso TypeScript'],
        ['En mi portfolio implementé pruebas en TypeScript con Jest.', 'implementé pruebas en TypeScript'],
    ].map(([fuente, cita]) => [
        `práctica profesional acreditada: ${cita}`, 'TypeScript obligatorio.', {
            m: true, p: 0, r: 'TypeScript', o: 'TypeScript obligatorio.', c: ['perfil_profesional', cita],
        }, { perfil_profesional: fuente },
    ]),
    ...[
        ['Contador', 'Buscamos Contador para liquidar impuestos y preparar balances.'],
        ['Contador con tareas nominales', 'Buscamos Contador para la liquidación de impuestos y la preparación de balances.', 'Contador'],
        ['Cajero', 'Buscamos Cajero para cobrar en caja y recibir pagos.'],
        ['Cocinero', 'Buscamos Cocinero para preparar comidas en un restaurante.'],
        ['Camarero', 'Buscamos un Camarero para servir mesas.'],
    ].map(([caso, o, r = caso]) => [`alcance de ${caso} en el cuerpo`, o, { m: false, p: 0, r, o, c: null }, PERFIL]),
])('persiste %s al 0 %% con firma y publica caché después', async (_caso, descripcion, respuesta, perfil, releerCache = false) => {
    const oferta = { ...OFERTA, descripcion };
    const estado = respuesta.m ? 'aprobada' : 'rechazada';
    const razon = `${respuesta.m ? 'Compatibilidad' : 'Alcance del rol'}: «${respuesta.r}».`;
    const guardarFila = ofertas.actualizarEvaluacion.getMockImplementation();
    ofertas.actualizarEvaluacion.mockImplementationOnce(async (...args) => {
        expect(cache.guardarCache).not.toHaveBeenCalled();
        return guardarFila(...args);
    });
    fetchSimulado.mockResolvedValueOnce(http(respuesta));
    const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
    expect(lote).toMatchObject({ evaluadas: 1, aprobadas: Number(respuesta.m), rechazadas: Number(!respuesta.m), errores: 0,
        detalle: [{ estado, razon, error: false }], metricas_lote: { decisiones_validas: 1, intentos_http: 1 } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    const [, estadoGuardado, motivoGuardado, puntaje, error, , firma, desglose] = ofertas.actualizarEvaluacion.mock.lastCall;
    expect({ estadoGuardado, motivoGuardado, puntaje, error, firma, desglose }).toMatchObject({ estadoGuardado: estado,
        motivoGuardado: razon, puntaje: 0, error: null, firma: expect.stringMatching(/^[a-f0-9]{64}$/), desglose: { decision_binaria: true,
            [respuesta.m ? 'cumplidos' : 'no_cumplidos']: [expect.objectContaining({ requisito: respuesta.r, evidencia_oferta: respuesta.o,
                evidencia_perfil: respuesta.c?.[1] || '' })],
        } });
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache.mock.lastCall[3]).toMatchObject({ match: respuesta.m, porcentaje: 0, razon, firma_criterios_evaluacion: firma });
    expect(almacen.size).toBe(1);
    if (releerCache) {
        expect(await servicio.evaluarOferta(oferta, undefined, undefined, perfil)).toMatchObject({
            match: respuesta.m, porcentaje: 0, razon, firma_criterios_evaluacion: firma,
        });
        expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    }
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
});

test.each([
    ['Requisitos obligatorios:\n- PHP', 'Requisitos obligatorios:\n- PHP', 'PHP'],
    ['Requisitos: PHP', 'PHP', 'PHP'],
    ['PHP obligatorio. Es requisito para el contrato.', 'PHP obligatorio. Es requisito para el contrato.', 'PHP'],
    ['PHP obligatorio. TypeScript deseable.', 'PHP obligatorio. TypeScript deseable.', 'PHP'],
    ...EXPERIENCIA_INGLESA_OBLIGATORIA.map(o => [o, o, 'PHP']),
    ...EXPERIENCIA_NODE_OBLIGATORIA.map(o => [o, o, 'Node.js', 'Node.js']),
    ...['C++', 'C#'].map(c => [`${c} experience is required.`, `${c} experience is required.`, c, c]),
    ...['No prior Docker experience is required.', 'No experience with Docker is required.', 'No production PHP experience is required.'].map(negada => {
        const o = `PHP experience is required. ${negada}`;
        return [o, o, 'PHP'];
    }),
    ...['PHP obligatorio. Deseables: Docker.', 'PHP obligatorio. Opcionales:\nDocker', 'PHP obligatorio.\nDeseables:\nDocker']
        .map(o => [o, o, 'PHP']),
    ...['PHP y Docker son obligatorios', 'PHP y Docker son obligatorios.'].map(r => [
        'PHP y Docker son obligatorios. TypeScript deseable.', 'PHP y Docker son obligatorios. TypeScript deseable.', r,
    ]),
    ...['PHP y Docker son obligatorios.', 'Se requieren PHP y Docker.']
        .flatMap(clausula => [[clausula, clausula, 'PHP'], [clausula, clausula, clausula]]),
])('conserva el rechazo firmado al 90 %%: %j (cita %j, motivo %j)', async (descripcion, o, r, c = 'PHP') => {
    const oferta = { ...OFERTA, descripcion };
    const perfil = c === 'PHP' ? PERFIL : { ...PERFIL, stack_tecnologico: ['TypeScript'], conocimientos_ausentes: [c] };
    preferencias.obtenerPreferencias.mockResolvedValue(perfil);
    const razon = `Incompatibilidad: «${r}».`;
    const guardarFila = ofertas.actualizarEvaluacion.getMockImplementation();
    ofertas.actualizarEvaluacion.mockImplementationOnce(async (...args) => {
        const fila = await guardarFila(...args);
        expect(cache.guardarCache).not.toHaveBeenCalled();
        return fila;
    });
    fetchSimulado.mockResolvedValueOnce(http({ ...RECHAZO, r, o, c: ['conocimientos_ausentes', c] }));
    const lote = await servicio.evaluarOfertasPendientes([oferta]);
    expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0,
        detalle: [{ estado: 'rechazada', razon, error: false }], metricas_lote: { decisiones_validas: 1, intentos_http: 1 } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(196, 'rechazada', razon, 90, null, null,
        expect.stringMatching(/^[a-f0-9]{64}$/), expect.objectContaining({ exclusiones: [{ requisito: r, tipo: 'obligatorio',
            evidencia_oferta: o, evidencia_perfil: c, explicacion: razon }] }), descripcion, oferta.descripcion_modificada_en);
    expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    const firma = ofertas.actualizarEvaluacion.mock.lastCall[6];
    expect(cache.guardarCache.mock.lastCall[3]).toMatchObject({ match: false, porcentaje: 90, razon, firma_criterios_evaluacion: firma });
    expect(almacen.size).toBe(1);
    expect(await servicio.evaluarOferta(oferta, undefined, undefined, perfil)).toMatchObject({
        match: false, porcentaje: 90, razon, firma_criterios_evaluacion: firma,
    });
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
});

test.each([
    ['requirements', 'PHP', PERFIL, 'PHP'],
    ['requisitos', 'PHP', PERFIL, 'PHP'],
    ['requirements', 'Node.js', PERFIL_SIN_NODE, 'Node.js'],
    ['requisitos', 'Node.js. Docker deseable.', PERFIL_SIN_NODE, 'Node.js'],
])('persiste un rechazo respaldado por %s: %s', async (campo, valor, perfil, requisito) => {
    const oferta = { ...OFERTA, descripcion: 'Desarrollo web con TypeScript.', datos_crudos: { [campo]: valor } };
    fetchSimulado.mockResolvedValueOnce(http({ ...RECHAZO, r: requisito, o: requisito, c: ['conocimientos_ausentes', requisito] }));
    const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
    const razon = `Incompatibilidad: «${requisito}».`;
    expect(lote).toMatchObject({ aprobadas: 0, rechazadas: 1, errores: 0, detalle: [{ estado: 'rechazada', razon, error: false }],
        metricas_lote: { decisiones_validas: 1, intentos_http: 1 } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(196, 'rechazada', razon, 90, null, null,
        expect.stringMatching(/^[a-f0-9]{64}$/), expect.objectContaining({ exclusiones: [{ requisito, tipo: 'obligatorio',
            evidencia_oferta: requisito, evidencia_perfil: requisito, explicacion: razon }] }), ...guardiaOferta(oferta));
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache.mock.invocationCallOrder[0]).toBeGreaterThan(ofertas.actualizarEvaluacion.mock.invocationCallOrder[0]);
});

const CAMPOS_INDEPENDIENTES = [
    ['requirements primero', { requirements: 'Deseables:\nDocker', requisitos: 'PHP' }],
    ['requisitos primero', { requisitos: 'PHP', requirements: 'Deseables:\nDocker' }],
    ['valores en campos invertidos', { requirements: 'PHP', requisitos: 'Deseables:\nDocker' }],
];

test.each([
    ['evaluacion-v32', 'Decidí match (true = Aprobada, false = Rechazada) únicamente por la evidencia contrastada con el perfil; el porcentaje sólo ordena. Los requisitos deseables no bloquean. No inventes competencias ni ignores excluyentes reales. Si el texto es realmente insuficiente para evaluar requisitos, registrá Información suficiente de la oferta en por_confirmar con tipo obligatorio.'],
    ['evaluacion-v33', 'Decidí por la evidencia contrastada con el perfil; el porcentaje sólo ordena. No inventes competencias ni requisitos. Si falta respaldo, devolvé el objeto sin veredicto.'],
])('el mensaje y la huella de %s mantienen el orden y la deduplicación históricos', (version, cierre) => {
    const datos_crudos = { requirements: [' Deseables:\nDocker ', 'PHP', 'TypeScript obligatorio.'], requisitos: ['php', 'Go'] };
    const oferta = { ...OFERTA, descripcion: 'TypeScript obligatorio.', datos_crudos };
    const entradaEsperada = {
        mensaje_usuario: ['Título: Desarrollo Junior', 'Modalidad: remoto', '',
            'Descripción provista de la oferta (completitud no verificada):', 'TypeScript obligatorio.', '',
            'Requisitos adicionales provistos por la fuente (evaluar junto con la descripción):',
            'Deseables:', 'Docker', 'PHP', 'Go', '', cierre].join('\n'),
        datos_crudos: { description: '', descriptionHtml: '', jobDescription: '', job_description: '', ...datos_crudos },
        modalidad_metadatos: 'remoto', version,
    };
    const identidad = construirIdentidadEvaluacion(oferta, PERFIL, { version });
    expect(construirEntradaOferta(oferta, version)).toEqual(entradaEsperada);
    expect(identidad.hash_oferta).toBe(crearHash(entradaEsperada));
});

test.each(CAMPOS_INDEPENDIENTES)('conserva el rechazo al 95 %% por PHP con %s', async (_caso, datos_crudos) => {
    const oferta = { ...OFERTA, descripcion: 'TypeScript obligatorio.', datos_crudos };
    fetchSimulado.mockResolvedValueOnce(http({ ...RECHAZO, p: 95, o: 'PHP' }));
    const lote = await servicio.evaluarOfertasPendientes([oferta]);
    const razon = 'Incompatibilidad: «PHP».';
    expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0, detalle: [{ estado: 'rechazada', razon, error: false }],
        metricas_lote: { decisiones_validas: 1, intentos_http: 1 } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(196, 'rechazada', razon, 95, null, null,
        expect.stringMatching(/^[a-f0-9]{64}$/), expect.objectContaining({ exclusiones: [{ requisito: 'PHP', tipo: 'obligatorio',
            evidencia_oferta: 'PHP', evidencia_perfil: 'PHP', explicacion: razon }] }), ...guardiaOferta(oferta));
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache.mock.invocationCallOrder[0]).toBeGreaterThan(ofertas.actualizarEvaluacion.mock.invocationCallOrder[0]);
});

test.each(CAMPOS_INDEPENDIENTES)('la ausencia de PHP contradice la aprobación al 15 %% con %s', async (_caso, datos_crudos) => {
    const oferta = { ...OFERTA, descripcion: 'TypeScript obligatorio.', datos_crudos };
    fetchSimulado.mockResolvedValueOnce(http({ ...APROBACION, p: 15, o: oferta.descripcion }));
    const lote = await servicio.evaluarOfertasPendientes([oferta]);
    const razon = 'DeepSeek devolvió una evaluación sin estructura o respaldo válido.';
    expect(lote).toMatchObject({ evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1, detalle: [{ estado: 'pendiente', razon, error: true }],
        metricas_lote: { decisiones_validas: 0, intentos_http: 1, fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 } } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(196, 'pendiente', razon, null, razon, null, null, null,
        ...guardiaOferta(oferta));
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(almacen.size).toBe(0);
});

test.each([
    ['opcional explícito', { requirements: 'PHP deseable.' }, 'PHP'],
    ['opcional por encabezado propio', { requirements: 'TypeScript', requisitos: 'Deseables:\nPHP' }, 'PHP'],
    ['negado', { requisitos: 'No se requiere PHP.' }, 'PHP'],
    ['no literal', { requirements: 'php' }, 'PHP'],
    ['cita formada al unir dos campos', { requirements: 'Docker', requisitos: 'PHP' }, 'Docker\nPHP'],
])('no firma por requisito adicional %s', async (_caso, datos_crudos, o) => {
    const oferta = { ...OFERTA, descripcion: 'Desarrollo web con TypeScript.', datos_crudos };
    fetchSimulado.mockResolvedValueOnce(http({ ...RECHAZO, o }));
    const lote = await servicio.evaluarOfertasPendientes([oferta]);
    const razon = 'DeepSeek devolvió una evaluación sin estructura o respaldo válido.';
    expect(lote).toMatchObject({ evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1, detalle: [{ estado: 'pendiente', razon, error: true }],
        metricas_lote: { decisiones_validas: 0, intentos_http: 1, fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 } } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(196, 'pendiente', razon, null, razon, null, null, null,
        ...guardiaOferta(oferta));
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test.each([
    ['Deseables:\nPHP', PERFIL], ['No se requiere PHP.', PERFIL], ['PHP o TypeScript obligatorio.', PERFIL],
    ['Deseables:\nNode.js', PERFIL_SIN_NODE], ['No se requiere Node.js.', PERFIL_SIN_NODE], ['Node', PERFIL_SIN_NODE],
])('la lista adicional no impide aprobar por %s', async (requisitos, perfil) => {
    const oferta = { ...OFERTA, descripcion: 'TypeScript obligatorio.', datos_crudos: { requirements: 'TypeScript', requisitos } };
    fetchSimulado.mockResolvedValueOnce(http({ ...APROBACION, p: 15, o: oferta.descripcion }));
    const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
    const razon = 'Compatibilidad: «TypeScript».';
    expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 1, rechazadas: 0, errores: 0, detalle: [{ estado: 'aprobada', razon, error: false }],
        metricas_lote: { decisiones_validas: 1, intentos_http: 1 } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion.mock.lastCall.slice(1, 7)).toEqual([
        'aprobada', razon, 15, null, { version: 'prioridad-ia-v1', detectada: false, puntaje: 0, categorias: [], evidencias: [] },
        expect.stringMatching(/^[a-f0-9]{64}$/),
    ]);
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache.mock.invocationCallOrder[0]).toBeGreaterThan(ofertas.actualizarEvaluacion.mock.invocationCallOrder[0]);
});

test.each([
    [{ requirements: 'PHP' }, PERFIL],
    [{ requirements: 'Node.js' }, PERFIL_SIN_NODE],
    [{ requisitos: 'Node.js. Docker deseable.' }, PERFIL_SIN_NODE],
])('una capacidad ausente en %j contradice una aprobación', async (datos_crudos, perfil) => {
    const oferta = { ...OFERTA, descripcion: 'Desarrollo web con TypeScript.', datos_crudos };
    const respuesta = { ...APROBACION, o: 'TypeScript' };
    fetchSimulado.mockResolvedValueOnce(http(respuesta));
    const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
    const razon = 'DeepSeek devolvió una evaluación sin estructura o respaldo válido.';
    expect(lote).toMatchObject({ evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1, detalle: [{ estado: 'pendiente', razon, error: true }],
        metricas_lote: { decisiones_validas: 0, intentos_http: 1, fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 } } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(196, 'pendiente', razon, null, razon, null, null, null,
        ...guardiaOferta(oferta));
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test.each([
    ['ia_aprobada_compacta', 'correcto', 1, 'aprobada', 85, 'JavaScript', 'desarrollar aplicaciones JavaScript'],
    ['ia_rechazada', 'ia_rechazada', 2, 'rechazada', 20, 'Kafka', 'Kafka es obligatorio'],
    ['ia_aprobada_con_evidencia', 'correcto', 2, 'aprobada', 85, 'JavaScript', 'desarrollar aplicaciones JavaScript'],
    ['ia_decision_binaria', 'ia_decision_binaria', 1, 'aprobada', 25, 'JavaScript', 'desarrollar aplicaciones JavaScript'],
    ['ia_decision_binaria', 'ia_decision_binaria', 2, 'rechazada', 90, 'Active Directory', 'Active Directory es obligatorio'],
])('doble #57 %s sobre datos %s, oferta %i, persiste el veredicto compacto', async (escenario, datos, id, estado, puntaje, requisito, cita) => {
    const proveedores = crearProveedores();
    proveedores.cambiar(datos);
    const apify = new proveedores.modulos['apify-client'].ApifyClient();
    const { items } = await apify.dataset('hKByXkMQaC5Qt9UMN-dataset').listItems();
    const oferta = { ...normalizarOfertaLinkedin(items[id - 1]), id, estado_evaluacion: 'pendiente',
        evaluacion_error_mensaje: escenario === 'ia_aprobada_compacta' ? 'Fallo sintético de IA (503).' : null };
    // Hechos relevantes del fixture preparado por #57: JavaScript en SQL 008 y Kafka ausente en SQL 011.
    // Para el caso binario F, la prueba de navegador declara Active Directory en sus preferencias.
    const perfil = { perfil_profesional: 'Desarrollo junior JavaScript', tecnologias_detalle: [{ nombre: 'JavaScript', nivel: 'avanzado' }],
        conocimientos_ausentes: [escenario === 'ia_decision_binaria' ? 'Active Directory' : 'Kafka'] };
    proveedores.cambiar(escenario);
    fetchSimulado.mockImplementationOnce(proveedores.fetch);
    const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
    const aprobada = estado === 'aprobada';
    const razon = `${aprobada ? 'Compatibilidad' : 'Incompatibilidad'}: «${requisito}».`;
    expect(lote).toMatchObject({ aprobadas: Number(aprobada), rechazadas: Number(!aprobada), errores: 0, detalle: [{ estado, razon, error: false }],
        metricas_lote: { decisiones_validas: 1, intentos_http: 1 } });
    expect(oferta.descripcion).toContain(cita);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    const [idGuardado, estadoGuardado, razonGuardada, p, error, , firma, desglose] = ofertas.actualizarEvaluacion.mock.lastCall;
    expect([idGuardado, estadoGuardado, razonGuardada, p, error, firma]).toEqual([id, estado, razon, puntaje, null, expect.stringMatching(/^[a-f0-9]{64}$/)]);
    expect(desglose[aprobada ? 'cumplidos' : 'exclusiones']).toEqual([expect.objectContaining({ requisito,
        evidencia_oferta: cita, evidencia_perfil: requisito, explicacion: razon })]);
    expect(proveedores.llamadas.filter(llamada => llamada.tipo === 'http')).toEqual([{
        tipo: 'http', destino: 'https://api.deepseek.com/v1/chat/completions',
        ...(escenario === 'ia_decision_binaria' ? { ofertaSintetica: id } : {}),
    }]);
    expect(proveedores.inesperadas).toEqual([]);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache.mock.invocationCallOrder[0]).toBeGreaterThan(ofertas.actualizarEvaluacion.mock.invocationCallOrder[0]);
});

test('el wire legado correcto de #57 no recupera un pendiente con el contrato activo', async () => {
    const proveedores = crearProveedores();
    const oferta = { ...normalizarOfertaLinkedin(ofertaLinkedin()), id: 1, estado_evaluacion: 'pendiente',
        evaluacion_error_mensaje: 'Fallo sintético de IA (503).' };
    fetchSimulado.mockImplementationOnce(proveedores.fetch);
    const lote = await servicio.evaluarOfertasPendientes([oferta], null, {
        preferenciasFijadas: { perfil_profesional: 'Desarrollo junior JavaScript', tecnologias_detalle: [{ nombre: 'JavaScript', nivel: 'avanzado' }] },
    });
    const razon = 'DeepSeek devolvió una evaluación sin estructura o respaldo válido.';
    expect(lote).toMatchObject({ aprobadas: 0, rechazadas: 0, errores: 1, detalle: [{ estado: 'pendiente', razon, error: true }],
        metricas_lote: { decisiones_validas: 0, intentos_http: 1, fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 } } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(1, 'pendiente', razon, null, razon, null, null, null, ...guardiaOferta(oferta));
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('un nivel confirmado del candidato sirve como evidencia literal del nivel del puesto', async () => {
    const oferta = { ...OFERTA, descripcion: 'Buscamos una persona Junior.' };
    fetchSimulado.mockResolvedValueOnce(http({ m: true, p: 25, r: 'Junior', o: oferta.descripcion, c: ['nivel_real_seniority', 'Junior'] }));
    const lote = await servicio.evaluarOfertasPendientes([oferta]);
    expect(lote).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
    expect(ofertas.actualizarEvaluacion.mock.lastCall[7].cumplidos).toEqual([expect.objectContaining({ requisito: 'Junior', evidencia_perfil: 'Junior' })]);
});

test('una cita que aparece después del envío no acredita el contenido consultado', async () => {
    const oferta = { ...OFERTA, descripcion: 'TypeScript disponible como capacitación.' };
    fetchSimulado.mockImplementationOnce(async () => {
        oferta.descripcion = OFERTA.descripcion;
        return http(APROBACION);
    });
    const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, PERFIL);
    expect(resultado).toMatchObject({ match: null, codigo_error: 'RESPUESTA_INVALIDA', firma_criterios_evaluacion: null });
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('un rechazo por alcance cita el cuerpo decisivo sin exigir que repita el título', async () => {
    const oferta = { ...OFERTA, titulo: 'Inspector de planta', descripcion: 'QA industrial: inspección física en una línea de producción.' };
    fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 90, r: 'QA industrial', o: oferta.descripcion, c: null }));
    const lote = await servicio.evaluarOfertasPendientes([oferta]);
    expect(lote).toMatchObject({ aprobadas: 0, rechazadas: 1, errores: 0 });
    expect(ofertas.actualizarEvaluacion.mock.lastCall[7].no_cumplidos).toEqual([{
        requisito: 'QA industrial', tipo: 'desconocido', evidencia_oferta: oferta.descripcion, evidencia_perfil: '', explicacion: 'Alcance del rol: «QA industrial».',
    }]);
});

test('compara mayúsculas sólo entre citas realmente literales en sus fuentes', async () => {
    const oferta = { ...OFERTA, descripcion: 'Se usa typescript en el puesto.' };
    fetchSimulado.mockResolvedValueOnce(http({ ...APROBACION, r: 'typescript', o: oferta.descripcion }));
    const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, PERFIL);
    expect(resultado).toMatchObject({ match: true, porcentaje: 25, explicacion: { cumplidos: [expect.objectContaining({
        requisito: 'typescript', evidencia_oferta: oferta.descripcion, evidencia_perfil: 'TypeScript',
    })] } });
});

test.each([
    ['Experiencia en soporte de aplicaciones.', false, null],
    ['Al menos 2 años de experiencia en soporte.', false, null],
    ['Al menos 5 años de experiencia en soporte.', false, 90],
    ['Al menos 5 años de experiencia en soporte.', true, null],
    ['Máximo 3 años de experiencia laboral formal excluyente.', false, null],
])('un dato numérico sólo respalda la comparación citada: %s, match=%s', async (descripcion, m, porcentaje) => {
    const oferta = { ...OFERTA, descripcion };
    const r = descripcion.startsWith('Experiencia') ? 'Experiencia' : 'años de experiencia';
    fetchSimulado.mockResolvedValueOnce(http({ m, p: 90, r, o: descripcion, c: ['anios_experiencia_reales', '3'] }));
    const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, { ...PERFIL, anios_experiencia_reales: 3 });
    expect(resultado).toMatchObject(porcentaje === null ? { match: null, porcentaje: null, codigo_error: 'RESPUESTA_INVALIDA' }
        : { match: false, porcentaje, razon: 'Incompatibilidad: «años de experiencia».' });
});

// Controles de Work sobre el servicio público, con el mismo transporte y almacenamiento sintéticos.
const LISTA_WORK = 'PHP, Docker, and Git are mandatory.';
const AGRUPADO_WORK = 'Se requiere (PHP o TypeScript) y Docker';
const PERFIL_WORK_DOCKER = { ...PERFIL, conocimientos_ausentes: ['PHP', 'Docker'] };
const PYTHON_WORK = { ...PERFIL, perfil_profesional: 'No manejo Python.' };
const RECHAZO_PYTHON_WORK = { ...RECHAZO, r: 'Python', o: 'Python', c: ['perfil_profesional', 'No manejo Python.'] };
const DESCRIPCION_WORK = 'Desarrollo de aplicaciones web.';
const APROBACION_WORK = { ...APROBACION, o: 'TypeScript para mantener la aplicación.' };
const SOPORTE_MIXTO_WORK = 'Buscamos soporte IT para reparar impresoras.';
const SOPORTE_FISICO_WORK = 'Soporte IT: reparación de impresoras y sustitución de componentes.';
const RECHAZO_SOPORTE_WORK = { ...RECHAZO, r: 'soporte IT', o: SOPORTE_MIXTO_WORK, c: null };

async function comprobarDecisionWork({ descripcion, datos_crudos, perfil, respuesta, valida, cacheada }) {
    const oferta = { ...OFERTA, descripcion, ...(datos_crudos ? { datos_crudos } : {}) };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    let previo;
    if (cacheada) {
        const { hash_oferta, firma_criterios_evaluacion, criterios } = construirIdentidadEvaluacion(oferta, perfil);
        const razonPrevia = `${respuesta.m ? 'Compatibilidad' : respuesta.c ? 'Incompatibilidad' : 'Alcance del rol'}: «${respuesta.r}».`;
        let entrada = { ...legado(respuesta, respuesta.m ? 'cumplidos' : respuesta.c ? 'exclusiones' : 'no_cumplidos', razonPrevia),
            firma_criterios_evaluacion };
        if (valida) {
            // Una decisión válida de v34 conserva el grupo y el tipo que determinó el servicio real.
            fetchSimulado.mockResolvedValueOnce(http(respuesta));
            entrada = await servicio.evaluarOferta(oferta, undefined, undefined, perfil, { forzar: true });
            expect(entrada).toMatchObject({ match: respuesta.m, porcentaje: respuesta.p, razon: razonPrevia, firma_criterios_evaluacion });
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            fetchSimulado.mockClear();
        }
        almacen.set(JSON.stringify([hash_oferta, firma_criterios_evaluacion, criterios.modelo]), entrada);
        previo = JSON.stringify([...almacen]);
    }
    fetchSimulado.mockResolvedValueOnce(http(respuesta));
    const lote = await servicio.evaluarOfertasPendientes(undefined, null, { preferenciasFijadas: perfil });
    const acierto = valida && Boolean(cacheada);
    const consultas = Number(!acierto);
    const escriturasCache = Number(valida && !acierto);
    const estado = !valida ? 'pendiente' : respuesta.m ? 'aprobada' : 'rechazada';
    const razon = valida
        ? `${respuesta.m ? 'Compatibilidad' : respuesta.c ? 'Incompatibilidad' : 'Alcance del rol'}: «${respuesta.r}».`
        : 'DeepSeek devolvió una evaluación sin estructura o respaldo válido.';
    expect(lote).toMatchObject({ evaluadas: Number(valida), aprobadas: Number(estado === 'aprobada'),
        rechazadas: Number(estado === 'rechazada'), errores: Number(!valida), supersedidas: 0,
        detalle: [{ estado, razon, error: !valida }], metricas_lote: { cache_hits: Number(acierto), decisiones_validas: Number(valida),
            intentos_http: consultas, fallos_finales_por_causa: valida ? {} : { RESPUESTA_INVALIDA: 1 } } });
    expect(fetchSimulado).toHaveBeenCalledTimes(consultas);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion.mock.lastCall.slice(0, 7)).toEqual([196, estado, razon,
        valida ? respuesta.p : null, valida ? null : razon,
        estado === 'aprobada' ? expect.objectContaining({ detectada: false }) : null,
        valida ? expect.stringMatching(/^[a-f0-9]{64}$/) : null]);
    expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
    expect(cache.guardarCache).toHaveBeenCalledTimes(escriturasCache);
    expect(almacen.size).toBe(Number(Boolean(valida || cacheada)));
    if (!valida) {
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(196, estado, razon, null, razon, null, null, null,
            ...guardiaOferta(oferta));
        if (cacheada) expect(JSON.stringify([...almacen])).toBe(previo);
    }
    if (valida) {
        const firma = ofertas.actualizarEvaluacion.mock.lastCall[6];
        const esperado = { match: respuesta.m, porcentaje: respuesta.p, razon, firma_criterios_evaluacion: firma };
        if (escriturasCache) {
            expect(cache.guardarCache.mock.lastCall[3]).toMatchObject(esperado);
            expect(cache.guardarCache.mock.invocationCallOrder[0]).toBeGreaterThan(ofertas.actualizarEvaluacion.mock.invocationCallOrder[0]);
        }
        const relectura = await servicio.evaluarOferta(oferta, undefined, undefined, perfil);
        expect(relectura).toMatchObject(esperado);
        expect(Object.values(relectura.explicacion).flat()).toContainEqual(expect.objectContaining({ requisito: respuesta.r,
            evidencia_oferta: respuesta.o, evidencia_perfil: respuesta.c?.[1] ?? '' }));
        expect(fetchSimulado).toHaveBeenCalledTimes(consultas);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        expect(cache.guardarCache).toHaveBeenCalledTimes(escriturasCache);
    }
}

test.each([
    ['F1 lista con coma: aprobación contradicha', `${APROBACION_WORK.o} ${LISTA_WORK}`, PERFIL, APROBACION_WORK, false],
    ['F1 lista con coma: rechazo literal de PHP', `${APROBACION_WORK.o} ${LISTA_WORK}`, PERFIL, { ...RECHAZO, o: LISTA_WORK }, true],
    ['F1 grupo: aprobación contradicha por Docker', AGRUPADO_WORK, PERFIL_WORK_DOCKER, { ...APROBACION_WORK, o: AGRUPADO_WORK }, false],
    ['F1 grupo: rechazo literal de Docker', AGRUPADO_WORK, PERFIL_WORK_DOCKER, { ...RECHAZO, r: 'Docker', o: AGRUPADO_WORK,
        c: ['conocimientos_ausentes', 'Docker'] }, true],
    ['F1 grupo: OR acreditado y condición independiente cumplida', AGRUPADO_WORK, { ...PERFIL, stack_tecnologico: ['TypeScript', 'Docker'] },
        { ...APROBACION_WORK, o: AGRUPADO_WORK }, true],
    ['F1 grupo: no rechaza PHP si la alternativa se acredita', AGRUPADO_WORK, PERFIL, { ...RECHAZO, o: AGRUPADO_WORK }, false],
    ['F1 grupo: no borra una condición de lista bajo encabezado', DESCRIPCION_WORK, PERFIL_WORK_DOCKER,
        { ...RECHAZO, r: 'Docker', o: 'Docker', c: ['conocimientos_ausentes', 'Docker'] }, true, { requirements: '(PHP o TypeScript) y Docker' }],
    ['F1 grupo: cita la alternativa completa y niega ambas ramas', AGRUPADO_WORK, { perfil_profesional: 'No manejo PHP ni TypeScript.' },
        { ...RECHAZO, r: 'PHP o TypeScript', o: AGRUPADO_WORK, c: ['perfil_profesional', 'No manejo PHP ni TypeScript.'] }, true],
    ['F1 OR anterior satisfecho', ALTERNATIVA_BINARIA, PERFIL, APROBACION_DISYUNTIVA, true],
    ['F1 obligación independiente anterior', ALTERNATIVA_MAS_PHP, PERFIL, APROBACION_RAMA, false],
])('%s en respuesta nueva y relectura válida', async (_caso, descripcion, perfil, respuesta, valida, datos_crudos = undefined) => {
    await comprobarDecisionWork({ descripcion, datos_crudos, perfil, respuesta, valida });
});

test.each([
    ['F1 lista con coma: aprobación previa contradicha', `${APROBACION_WORK.o} ${LISTA_WORK}`, PERFIL, APROBACION_WORK],
    ['F1 grupo: aprobación previa contradicha por Docker', AGRUPADO_WORK, PERFIL_WORK_DOCKER, { ...APROBACION_WORK, o: AGRUPADO_WORK }],
    ['F1 rechazo previo por rama PHP con OR acreditado', AGRUPADO_WORK, PERFIL, { ...RECHAZO, o: AGRUPADO_WORK }],
    ['F2 rechazo previo por recorte opcional', DESCRIPCION_WORK, PYTHON_WORK, RECHAZO_PYTHON_WORK, { requirements: 'Deseables:\nPython' }],
    ['F3 rechazo previo pese a resolución propia', `${SOPORTE_MIXTO_WORK} También resolverá incidentes de software.`, PERFIL, RECHAZO_SOPORTE_WORK],
    ['F4 aprobación previa por práctica ajena', 'TypeScript obligatorio.', { perfil_profesional: 'Tengo un compañero que usa TypeScript.' },
        { ...APROBACION, o: 'TypeScript obligatorio.', c: ['perfil_profesional', 'Tengo un compañero que usa TypeScript.'] }],
])('%s no es un acierto de caché', async (_caso, descripcion, perfil, respuesta, datos_crudos = undefined) => {
    await comprobarDecisionWork({ descripcion, datos_crudos, perfil, respuesta, valida: false, cacheada: true });
});

test.each([
    ['F2 recorte bajo encabezado opcional', DESCRIPCION_WORK, { requirements: 'Deseables:\nPython' }, PYTHON_WORK, RECHAZO_PYTHON_WORK, false],
    ['F2 recorte bajo encabezado obligatorio de esa fuente', DESCRIPCION_WORK, { requirements: 'Obligatorios:\nPython', requisitos: 'Deseables:\nDocker' },
        PYTHON_WORK, RECHAZO_PYTHON_WORK, true],
    ['F2 no toma como prueba una mención obligatoria fuera de la cita', 'Python obligatorio.',
        { requirements: 'Deseables:\nPython para prototipos.' }, PYTHON_WORK, { ...RECHAZO_PYTHON_WORK, o: 'Python para prototipos.' }, false],
    ['F2 no atribuye al recorte negado una cita afirmativa externa', 'Python obligatorio. No se requiere Python para prototipos.',
        undefined, PYTHON_WORK, { ...RECHAZO_PYTHON_WORK, o: 'Python para prototipos.' }, false],
    ['F2 afirmación en limitaciones no acredita incompatibilidad', 'Python obligatorio.', undefined,
        { ...PERFIL, limitaciones_explicitas: 'Python es mi lenguaje principal.' },
        { ...RECHAZO_PYTHON_WORK, c: ['limitaciones_explicitas', 'Python es mi lenguaje principal.'] }, false],
    ['F2 negación en limitaciones acredita incompatibilidad', 'Python obligatorio.', undefined,
        { ...PERFIL, limitaciones_explicitas: 'No manejo Python.' },
        { ...RECHAZO_PYTHON_WORK, c: ['limitaciones_explicitas', 'No manejo Python.'] }, true],
])('%s', async (_caso, descripcion, datos_crudos, perfil, respuesta, valida) => {
    await comprobarDecisionWork({ descripcion, datos_crudos, perfil, respuesta, valida });
});

const LISTA_ANTEPUESTA_R2 = 'Son obligatorios PHP, Docker y Git.';
const OR_MAS_DOCKER_R2 = 'Se requiere Python o Ruby, más Docker';
const PERFIL_RUBY_R2 = { ...PERFIL, stack_tecnologico: ['Ruby'], conocimientos_ausentes: ['Python', 'Docker'] };
const APROBACION_RUBY_R2 = { ...APROBACION, r: 'Ruby', o: OR_MAS_DOCKER_R2, c: ['stack_tecnologico', 'Ruby'] };
const RECHAZO_DOCKER_R2 = { ...RECHAZO, r: 'Docker', o: OR_MAS_DOCKER_R2, c: ['conocimientos_ausentes', 'Docker'] };

test.each([
    ['lista antepuesta: aprobación contradictoria', `${APROBACION_WORK.o} ${LISTA_ANTEPUESTA_R2}`, PERFIL, APROBACION_WORK, false],
    ['lista antepuesta: rechazo por PHP', `${APROBACION_WORK.o} ${LISTA_ANTEPUESTA_R2}`, PERFIL, { ...RECHAZO, o: LISTA_ANTEPUESTA_R2 }, true],
    ['OR con complemento: aprobación contradictoria', OR_MAS_DOCKER_R2, PERFIL_RUBY_R2, APROBACION_RUBY_R2, false],
    ['OR con complemento: rechazo por Docker', OR_MAS_DOCKER_R2, PERFIL_RUBY_R2, RECHAZO_DOCKER_R2, true],
    ['OR sin coma con complemento independiente', 'Se requiere Python o Ruby más Docker',
        { ...PERFIL_RUBY_R2, stack_tecnologico: ['Python'], conocimientos_ausentes: ['Ruby', 'Docker'] },
        { ...RECHAZO_DOCKER_R2, o: 'Se requiere Python o Ruby más Docker' }, true],
    ['OR satisfecho con complemento acreditado', OR_MAS_DOCKER_R2,
        { ...PERFIL_RUBY_R2, stack_tecnologico: ['Ruby', 'Docker'], conocimientos_ausentes: ['Python'] }, APROBACION_RUBY_R2, true],
    ['motivo disyuntivo completo con complemento sin coma', 'Se requiere Python o Ruby más Docker',
        { ...PERFIL_RUBY_R2, stack_tecnologico: ['Ruby', 'Docker'], conocimientos_ausentes: ['Python'] },
        { ...APROBACION_RUBY_R2, r: 'Python o Ruby', o: 'Se requiere Python o Ruby más Docker' }, true],
    ['OR antepuesto con una rama todavía sin confirmar', 'Es obligatorio Python o Ruby.', PERFIL_RUBY_R2,
        { ...RECHAZO, r: 'Python', o: 'Es obligatorio Python o Ruby.', c: ['conocimientos_ausentes', 'Python'] }, false],
    ['OR satisfecho no permite rechazar por Python', OR_MAS_DOCKER_R2, PERFIL_RUBY_R2,
        { ...RECHAZO_DOCKER_R2, r: 'Python', c: ['conocimientos_ausentes', 'Python'] }, false],
    ['OR con complemento opcional', 'Se requiere Python o Ruby, más Docker deseable.', PERFIL_RUBY_R2,
        { ...APROBACION_RUBY_R2, o: 'Python o Ruby' }, true],
    ['obligación antepuesta separada de una opción negada', 'No se requiere Docker. Son obligatorios C#, Node.js y Git.', PERFIL_SIN_NODE,
        { ...RECHAZO, r: 'Node.js', o: 'Node.js', c: ['conocimientos_ausentes', 'Node.js'] }, true],
    ['disyunción entre paréntesis anidados y complemento independiente', 'Se requiere (Python o (PHP o Ruby)), más Docker.',
        PERFIL_RUBY_R2, { ...APROBACION_RUBY_R2, o: 'Ruby' }, false],
].flatMap(([caso, ...fila]) => (fila[3] ? [false] : [false, true]).map(cacheada => [caso, cacheada, ...fila])))(
    'R2/F1 %s (caché previa: %s)', async (_caso, cacheada, descripcion, perfil, respuesta, valida) => {
    await comprobarDecisionWork({ descripcion, perfil, respuesta, valida, cacheada });
});

const OTRO_EQUIPO_R2 = 'La empresa usa Python en otro equipo.';
const PUESTO_R2 = 'El puesto es para probar interfaces con TypeScript.';
const CITA_NEGATIVA_R2 = 'No manejo Python.';

test.each([
    ['mención exacta del dictamen', `${PUESTO_R2} ${OTRO_EQUIPO_R2}`, OTRO_EQUIPO_R2, false],
    ['mención narrativa sin condición', `${PUESTO_R2} El producto fue desarrollado en Python.`, 'El producto fue desarrollado en Python.', false],
    ['obligación ajena explícita', `${PUESTO_R2} El otro equipo requiere Python obligatorio.`, 'El otro equipo requiere Python obligatorio.', false],
    ['predicado antepuesto para otro equipo', `${PUESTO_R2} Se requiere Python para otro equipo.`, 'Se requiere Python para otro equipo.', false],
    ['predicado de la vacante no se extiende al otro equipo', 'Se requiere TypeScript, mientras que otro equipo usa Python.',
        'Se requiere TypeScript, mientras que otro equipo usa Python.', false],
    ['la mención de otro equipo no cancela el requisito propio', 'Se requiere Python para esta vacante, mientras que otro equipo usa Ruby.',
        'Python', true],
    ['el recorte hereda la sección de otro equipo', `${PUESTO_R2}\nOtro equipo:\nPython es obligatorio.\nEsta vacante:\nTypeScript es obligatorio.`,
        'Python', false],
    ['la sección propia restablece el alcance', 'Otro equipo:\nSe requiere Ruby.\nEsta vacante:\nSe requiere Python.', 'Python', true],
    ['negación propia', `${PUESTO_R2} No se requiere Python.`, 'No se requiere Python.', false],
    ['requisito opcional del puesto', `${PUESTO_R2} Python es deseable.`, 'Python es deseable.', false],
    ['obligación propia', `${PUESTO_R2} Se requiere Python para el puesto.`, 'Python', true],
    ['obligación propia pese a narrativa aparte', `${PUESTO_R2} ${OTRO_EQUIPO_R2} Python es obligatorio para esta vacante.`,
        'Python es obligatorio para esta vacante.', true],
    ['obligación de un campo no presta respaldo a otro', `${PUESTO_R2} ${OTRO_EQUIPO_R2}`, OTRO_EQUIPO_R2, false,
        { requirements: 'Obligatorios:\nPython' }],
    ['narrativa dentro de un campo de requisitos', PUESTO_R2, OTRO_EQUIPO_R2, false, { requirements: OTRO_EQUIPO_R2 }],
    ['stack de un cliente dentro de requisitos', PUESTO_R2, 'Nuestro cliente usa Python.', false,
        { requirements: 'Nuestro cliente usa Python.' }],
    ['obligación de otro equipo en inglés', `${PUESTO_R2} Python is mandatory for another team.`,
        'Python is mandatory for another team.', false],
    ['el encabezado de ese campo sí respalda el elemento', PUESTO_R2, 'Python', true, { requisitos: 'Obligatorios:\nPython' }],
    ...[
        'Es obligatorio Python.', 'Es excluyente Python.', 'Es obligatorio Python para el puesto.', 'Es obligatorio Python y Docker.',
    ].flatMap(texto => [texto, 'Python'].map(cita => [
        `obligación propia antepuesta: ${texto} (${cita})`, `${PUESTO_R2} ${texto}`, cita, true,
    ])),
].flatMap(([caso, descripcion, o, valida, datos_crudos]) => ['perfil_profesional', 'limitaciones_explicitas'].flatMap(campo =>
    (valida ? [false] : [false, true]).map(cacheada => [caso, campo, cacheada, descripcion, o, valida, datos_crudos]))))(
    'R2/F2 %s: %s (caché previa: %s)', async (_caso, campo, cacheada, descripcion, o, valida, datos_crudos) => {
        await comprobarDecisionWork({ descripcion, datos_crudos, perfil: { ...PERFIL, [campo]: CITA_NEGATIVA_R2 },
            respuesta: { ...RECHAZO_PYTHON_WORK, o, c: [campo, CITA_NEGATIVA_R2] }, valida, cacheada });
    }
);

test('R2/F2 conserva el rechazo con una función no tecnológica propia y respaldada', async () => {
    const descripcion = 'Buscamos cajero para cobrar en caja.';
    const r = 'cajero';
    const cita = 'No tengo experiencia como cajero.';
    await comprobarDecisionWork({ descripcion, perfil: { perfil_profesional: cita },
        respuesta: { ...RECHAZO, r, o: descripcion, c: ['perfil_profesional', cita] }, valida: true });
});

test('R2/F2 conserva una condición de elegibilidad explícita y citada', async () => {
    const descripcion = 'Solo candidatos con autorización de trabajo.';
    const r = 'autorización de trabajo';
    const cita = 'No tengo autorización de trabajo.';
    await comprobarDecisionWork({ descripcion, perfil: { limitaciones_explicitas: cita },
        respuesta: { ...RECHAZO, r, o: descripcion, c: ['limitaciones_explicitas', cita] }, valida: true });
});

const PERFIL_R3 = { ...PERFIL, conocimientos_ausentes: ['PHP', 'Python', 'Docker'], perfil_profesional: 'No manejo PHP.' };
const RECHAZO_PYTHON_R3 = { ...RECHAZO_PYTHON_WORK, c: ['conocimientos_ausentes', 'Python'] };

const casosObligacionR3 = [
    ...[', Docker es deseable.', '. Docker es deseable.'].flatMap(sufijo => {
        const requisitos = `PHP y Git son obligatorios${sufijo}`;
        const descripcion = `${APROBACION_WORK.o} ${requisitos}`;
        return [
            [`aprobación contradicha (${sufijo})`, descripcion, APROBACION_WORK, false],
            [`rechazo literal de PHP (${sufijo})`, descripcion, { ...RECHAZO, o: requisitos }, true],
            [`Docker no es obligatorio (${sufijo})`, descripcion, { ...RECHAZO, r: 'Docker', o: requisitos,
                c: ['conocimientos_ausentes', 'Docker'] }, false],
            [`rechazo con carencia en prosa (${sufijo})`, descripcion, { ...RECHAZO, o: requisitos,
                c: ['perfil_profesional', 'No manejo PHP.'] }, true],
        ];
    }),
    ['OR satisfecho y obligación independiente antes del deseable', 'Se requiere (PHP o TypeScript) y Docker, Git es deseable.',
        { ...APROBACION_WORK, o: 'TypeScript' }, false],
    ['OR satisfecho y complemento deseable', 'Se requiere PHP o TypeScript, Docker es deseable.',
        { ...APROBACION_WORK, o: 'PHP o TypeScript' }, true],
    ['no se rechaza por la rama satisfecha por otra opción', 'Se requiere PHP o TypeScript, Docker es deseable.',
        { ...RECHAZO, o: 'Se requiere PHP o TypeScript' }, false],
    ['obligación para otro equipo no contradice la aprobación', `${APROBACION_WORK.o} PHP es obligatorio para otro equipo.`, APROBACION_WORK, true],
    ['el requisito propio contradice la aprobación', `${APROBACION_WORK.o} PHP es obligatorio para el puesto.`, APROBACION_WORK, false],
    ['obligación ajena en requirements no contradice la aprobación', APROBACION_WORK.o, APROBACION_WORK, true,
        { requirements: 'PHP es obligatorio para otro equipo.' }],
    ['la sección ajena no contradice la aprobación', APROBACION_WORK.o, APROBACION_WORK, true,
        { requirements: 'Otro equipo:\nPHP es obligatorio.', requisitos: 'Obligatorios:\nGit' }],
    ['la sección propia sí contradice la aprobación', APROBACION_WORK.o, APROBACION_WORK, false,
        { requirements: 'Otro equipo:\nGit es obligatorio.\nEsta vacante:\nPHP es obligatorio.' }],
    ['la carencia estructurada no acredita el rechazo ajeno', `${PUESTO_R2} Se requiere Python para otro equipo.`,
        { ...RECHAZO_PYTHON_R3, o: 'Se requiere Python para otro equipo.' }, false],
    ['la carencia estructurada acredita el rechazo propio', `${PUESTO_R2} Se requiere Python para el puesto.`,
        { ...RECHAZO_PYTHON_R3, o: 'Se requiere Python para el puesto.' }, true],
    ['un campo obligatorio no presta respaldo a una cita descriptiva ajena', `${PUESTO_R2} Se requiere Python para otro equipo.`,
        { ...RECHAZO_PYTHON_R3, o: 'Se requiere Python para otro equipo.' }, false, { requisitos: 'Obligatorios:\nPython' }],
    ['un encabezado de requisitos no vuelve propio un recorte ajeno', PUESTO_R2, RECHAZO_PYTHON_R3, false,
        { requirements: 'Otro equipo:\nObligatorios:\nPython' }],
    ['el recorte se respalda en la fuente propia, no en la ajena', PUESTO_R2, RECHAZO_PYTHON_R3, true,
        { requirements: 'Otro equipo:\nPython', requisitos: 'Obligatorios:\nPython' }],
    ['una sección deseable en otro campo no anula un recorte propio', PUESTO_R2, RECHAZO_PYTHON_R3, true,
        { requirements: 'Deseables:\nPython', requisitos: 'Obligatorios:\nPython' }],
    ['el requisito explícito de otro equipo no se vuelve propio en requisitos', PUESTO_R2,
        { ...RECHAZO_PYTHON_R3, o: 'Se requiere Python para otro equipo.' }, false,
        { requirements: 'Obligatorios:\nSe requiere Python para otro equipo.' }],
];

test.each(casosObligacionR3.flatMap(([caso, ...fila]) => [false, true].map(cacheada => [caso, cacheada, ...fila]))) (
    'R3/F1–F2 %s (caché previa: %s)', async (_caso, cacheada, descripcion, respuesta, valida, datos_crudos = undefined) => {
        await comprobarDecisionWork({ descripcion, datos_crudos, perfil: PERFIL_R3, respuesta, valida, cacheada });
    }
);

const CASOS_MISMO_CAMPO_R3 = [
    ...['PHP es obligatorio para otro equipo.', 'PHP es obligatorio para el puesto.'].map((o, propio) => [
        o, `${APROBACION_WORK.o} PHP es obligatorio para otro equipo. PHP es obligatorio para el puesto.`,
        { ...RECHAZO, o, c: ['perfil_profesional', 'No manejo PHP.'] }, Boolean(propio),
    ]),
    ...['Se requiere Python para otro equipo.', 'Se requiere Python para el puesto.'].map((o, propio) => [
        o, `${PUESTO_R2} Se requiere Python para el puesto. Se requiere Python para otro equipo.`,
        { ...RECHAZO_PYTHON_R3, o }, Boolean(propio),
    ]),
    ['rechazo de la obligación independiente después del OR', 'Se requiere (PHP o TypeScript) y Docker, Git es deseable.',
        { ...RECHAZO, r: 'Docker', o: 'Se requiere (PHP o TypeScript) y Docker, Git es deseable.',
            c: ['conocimientos_ausentes', 'Docker'] }, true],
];

test.each([false, true])('R3/F1 conserva el rechazo con las dos ramas citadas y un deseable aparte (caché previa: %s)', async cacheada => {
    const o = 'Se requiere (PHP o TypeScript) y Docker, Git es deseable.';
    const evidencia = 'No manejo PHP ni TypeScript.';
    await comprobarDecisionWork({ descripcion: o, perfil: { perfil_profesional: evidencia },
        respuesta: { ...RECHAZO, r: 'PHP o TypeScript', o, c: ['perfil_profesional', evidencia] }, valida: true, cacheada });
});

test.each(CASOS_MISMO_CAMPO_R3.flatMap(([caso, ...fila]) => [false, true].map(cacheada => [caso, cacheada, ...fila])))(
    'R3/F1–F2 misma fuente: %s (caché previa: %s)', async (_caso, cacheada, descripcion, respuesta, valida) => {
        await comprobarDecisionWork({ descripcion, perfil: PERFIL_R3, respuesta, valida, cacheada });
    }
);

const PHP_COLABORACION_R4 = 'PHP es obligatorio para colaborar con otros equipos.';
const PHP_AJENO_R4 = 'PHP es obligatorio para otro equipo.';
const NEGACION_PHP_R4 = ['perfil_profesional', 'No manejo PHP.'];
const PERFIL_TEXTUAL_R4 = { ...PERFIL, conocimientos_ausentes: [], perfil_profesional: NEGACION_PHP_R4[1] };

test.each([
    ['la colaboración propia contradice la aprobación', `${APROBACION_WORK.o} ${PHP_COLABORACION_R4}`, APROBACION_WORK, false],
    ['la colaboración propia respalda el rechazo estructurado', `${APROBACION_WORK.o} ${PHP_COLABORACION_R4}`,
        { ...RECHAZO, o: PHP_COLABORACION_R4 }, true],
    ['la colaboración propia respalda el rechazo textual en el campo citado', `${APROBACION_WORK.o} ${PHP_AJENO_R4}`,
        { ...RECHAZO, o: PHP_COLABORACION_R4, c: NEGACION_PHP_R4 }, true, { requirements: PHP_COLABORACION_R4 }, PERFIL_TEXTUAL_R4],
    ['el requisito propio en el campo adicional contradice la aprobación', APROBACION_WORK.o,
        APROBACION_WORK, false, { requirements: PHP_COLABORACION_R4 }],
    ['el recorte ajeno no toma prestada la obligación de otra aparición', `${APROBACION_WORK.o} ${PHP_COLABORACION_R4} ${PHP_AJENO_R4}`,
        { ...RECHAZO, o: PHP_AJENO_R4 }, false, { requirements: PHP_COLABORACION_R4 }],
    ['una mención posterior no cancela la obligación propia', `${APROBACION_WORK.o} PHP es obligatorio y el puesto brindará soporte para otros equipos.`,
        APROBACION_WORK, false],
    ['el marcador directo sigue siendo ajeno', `${APROBACION_WORK.o} ${PHP_AJENO_R4}`, APROBACION_WORK, true],
    ['el marcador directo con alcance exclusivo sigue siendo ajeno',
        `${APROBACION_WORK.o} PHP es obligatorio exclusivamente para otro equipo.`, APROBACION_WORK, true],
    ['una cita mixta conserva el requisito propio', APROBACION_WORK.o,
        { ...RECHAZO, o: `${PHP_COLABORACION_R4} Otro equipo usa PHP.` }, true,
        { requisitos: `${PHP_COLABORACION_R4} Otro equipo usa PHP.` }],
    ['la mención de un beneficiario no cambia el encabezado ajeno', APROBACION_WORK.o,
        { ...RECHAZO, o: PHP_COLABORACION_R4, c: NEGACION_PHP_R4 }, false,
        { requisitos: `Requisitos del otro equipo:\n${PHP_COLABORACION_R4}` }, PERFIL_TEXTUAL_R4],
    ...[
        ['PHP es obligatorio para un puesto en otro equipo.', false],
        ['PHP es obligatorio para la vacante de otro equipo.', false],
        ['PHP is mandatory for a position in another team.', false],
        ['PHP es obligatorio para dar soporte a un puesto en otro equipo.', true],
    ].flatMap(([o, propia]) => [
        [`aprobación ante «${o}»`, `${APROBACION_WORK.o} ${o}`, APROBACION_WORK, !propia],
        [`rechazo ante «${o}»`, `${APROBACION_WORK.o} ${o}`, { ...RECHAZO, o }, propia],
    ]),
].flatMap(([caso, descripcion, respuesta, valida, datos_crudos, perfil = PERFIL]) =>
    [false, true].map(cacheada => [caso, cacheada, descripcion, respuesta, valida, datos_crudos, perfil])))(
    'R4/F2 %s (caché previa: %s)', async (_caso, cacheada, descripcion, respuesta, valida, datos_crudos, perfil) => {
        await comprobarDecisionWork({ descripcion, datos_crudos, perfil, respuesta, valida, cacheada });
    }
);

test.each([
    ['destinatarios literal ajeno y propio', 'PHP es obligatorio para otros equipos y para este puesto.', true],
    ['destinatarios literal propio y ajeno', 'PHP es obligatorio para este puesto y para otros equipos.', true],
    ['destinatarios en inglés', 'PHP is required for other teams and for this position.', true],
    ['A: preposición compartida, ajeno primero', 'PHP es obligatorio para otros equipos y esta vacante.', true],
    ['B: preposición compartida, propio primero', 'PHP es obligatorio para esta vacante y otros equipos.', true],
    ['C: destinatario propio aditivo', 'PHP es obligatorio para otros equipos y también para este puesto.', true],
    ['D: solo restringe toda la lista', 'PHP es obligatorio solo para otros equipos y para este puesto.', true],
    ['E: el segundo predicado niega el requisito', 'PHP es obligatorio para otros equipos y no se exige para este puesto.', false],
    ['F: la vacante es beneficiaria de una acción ajena', 'PHP es obligatorio para otros equipos y para colaborar con este puesto.', false],
    ['G: soporte propio a otros equipos', 'PHP es obligatorio para dar soporte a otros equipos.', true],
    ['H: otras vacantes no incluyen la actual', 'PHP es obligatorio para otras vacantes.', false],
    ['I: el segundo predicado corresponde a otra tecnología', 'PHP es obligatorio para otros equipos y Python es obligatorio para esta vacante.', false],
    ['destinatario ajeno aditivo', 'PHP es obligatorio para este puesto y también para otros equipos.', true],
    ['solo restringe toda la lista en orden inverso', 'PHP es obligatorio solo para este puesto y para otros equipos.', true],
    ['solo mantiene la exclusividad sin destinatario propio', 'PHP es obligatorio solo para otro equipo.', false],
    ['solo no extiende un requisito negado', 'PHP no es obligatorio solo para otros equipos y para este puesto.', false],
    ['también no extiende un predicado ajeno', 'PHP es obligatorio solo para otros equipos y también se requiere Python para este puesto.', false],
    ['destinatario sólo ajeno', 'PHP es obligatorio exclusivamente para otro equipo.', false],
    ['destinatario nominal anidado', 'PHP es obligatorio para un puesto en otro equipo.', false],
    ['acción propia de colaboración', PHP_COLABORACION_R4, true],
    ['mención en acción subordinada al equipo', 'PHP es obligatorio para otros equipos y para dar soporte a este puesto.', false],
    ['rama opcional', 'PHP es obligatorio para otros equipos y para este puesto es deseable.', false],
    ['rama negada', 'PHP es obligatorio para otros equipos y no para este puesto.', false],
    ['destinatarios alternativos', 'PHP es obligatorio para otros equipos o para este puesto.', false],
    ['destinatarios alternativos en orden inverso', 'PHP es obligatorio para este puesto o para otros equipos.', false],
    ['otra cláusula', 'PHP es obligatorio para otros equipos. TypeScript es obligatorio para este puesto.', false],
    ['predicado de otra capacidad', 'PHP es obligatorio para otros equipos y Git es obligatorio para este puesto.', false],
    ['encabezado ajeno aun con coordinación', 'PHP es obligatorio para otros equipos y para este puesto.', false, 'Otro equipo:\n'],
].flatMap(([caso, o, propia, encabezado = '']) => {
    const descripcion = `${APROBACION_WORK.o}\n${encabezado}${o}`;
    return [false, true].flatMap(cacheada => [
        [caso, 'aprobación', cacheada, descripcion, APROBACION_WORK, !propia, PERFIL],
        [caso, 'rechazo estructurado', cacheada, descripcion, { ...RECHAZO, o }, propia, PERFIL],
        [caso, 'rechazo textual', cacheada, descripcion, { ...RECHAZO, o, c: NEGACION_PHP_R4 }, propia, PERFIL_TEXTUAL_R4],
    ]);
}))('R5/F2 %s, %s (caché previa: %s)', async (_caso, _veredicto, cacheada, descripcion, respuesta, valida, perfil) => {
    await comprobarDecisionWork({ descripcion, perfil, respuesta, valida, cacheada });
});

test.each([
    ['F3 resolución de incidentes propia', `${SOPORTE_MIXTO_WORK} También resolverá incidentes de software.`, RECHAZO_SOPORTE_WORK, false],
    ['F3 declaración nominal con dos tareas físicas', SOPORTE_FISICO_WORK,
        { ...RECHAZO_SOPORTE_WORK, r: 'Soporte IT', o: SOPORTE_FISICO_WORK }, true],
    ['F3 no confunde la resolución negada con tarea propia', `${SOPORTE_MIXTO_WORK} No resolverá incidentes de software.`, RECHAZO_SOPORTE_WORK, true],
    ['F3 no confunde el trabajo de otro equipo con tarea propia', `${SOPORTE_MIXTO_WORK} Otro equipo resolverá incidentes de software.`, RECHAZO_SOPORTE_WORK, true],
])('%s', async (_caso, descripcion, respuesta, valida) => {
    await comprobarDecisionWork({ descripcion, perfil: PERFIL, respuesta, valida });
});

test.each([
    ['F4 práctica de otra persona', 'TypeScript obligatorio.', 'TypeScript', 'Tengo un compañero que usa TypeScript.', false],
    ['F4 práctica propia fechada', 'TypeScript obligatorio.', 'TypeScript', 'En 2024 implementé una interfaz en TypeScript.', true],
    ['F4 rama de experiencia nominal', 'Se requiere PHP o TypeScript', 'PHP o TypeScript', 'Desarrollador frontend con TypeScript.', true],
    ['F4 práctica propia sin fecha', 'TypeScript obligatorio.', 'TypeScript', 'Implementé una interfaz en TypeScript.', true],
    ['F4 práctica negada en presencia de fecha', 'TypeScript obligatorio.', 'TypeScript', 'En 2024 no implementé una interfaz en TypeScript.', false],
])('%s', async (_caso, descripcion, r, prosa, valida) => {
    await comprobarDecisionWork({ descripcion, perfil: { conocimientos_ausentes: ['PHP'], perfil_profesional: prosa },
        respuesta: { ...APROBACION, r, o: descripcion, c: ['perfil_profesional', prosa] }, valida });
});

test.each([
    'Tengo una compañera que usa TypeScript.',
    'En 2024 tengo una compañera que usa TypeScript.',
    'Tengo dos compañeras que usan TypeScript.',
    'En 2024 tengo dos compañeras que usan TypeScript.',
    'Tengo una mentora que usa TypeScript.',
    'En 2024 tengo una mentora que usa TypeScript.',
].flatMap(prosa => [false, true].map(cacheada => [prosa, cacheada])))('F4 no atribuye práctica ajena al perfil: %s (caché: %s)', async (prosa, cacheada) => {
    const descripcion = 'TypeScript obligatorio.';
    await comprobarDecisionWork({
        descripcion, perfil: { perfil_profesional: prosa },
        respuesta: { ...APROBACION, o: descripcion, c: ['perfil_profesional', cacheada ? 'TypeScript' : prosa] },
        valida: false, cacheada,
    });
});

test.each([
    'En 2024 realizo pruebas en TypeScript.',
    'En 2024 hago pruebas con TypeScript.',
    'En 2024 tengo experiencia en TypeScript.',
].flatMap(prosa => [prosa, 'TypeScript'].map(cita => [prosa, cita])))('F4 conserva práctica propia fechada: %s, cita %s', async (prosa, cita) => {
    const descripcion = 'TypeScript obligatorio.';
    await comprobarDecisionWork({
        descripcion, perfil: { perfil_profesional: prosa },
        respuesta: { ...APROBACION, o: descripcion, c: ['perfil_profesional', cita] },
        valida: true,
    });
});

test.each([
    ['F4 experiencia React no sustituible por años generales', 'Mínimo de 2 años de experiencia con React', 'años de experiencia', ['React'], false],
    ['F4 mínimo inglés con requisito al final', '2 years of experience in QA are required', 'years of experience', [], true],
    ['F4 mínimo explícito anterior', 'At least 2 years of experience in QA.', 'years of experience', [], true],
])('%s', async (_caso, descripcion, r, conocimientos_ausentes, valida) => {
    await comprobarDecisionWork({ descripcion, perfil: { anios_experiencia_reales: 3, conocimientos_ausentes },
        respuesta: { ...APROBACION, r, o: descripcion, c: ['anios_experiencia_reales', '3'] }, valida });
});

test.each([
    ['Funciones con tareas nominales coordinadas', 'Funciones: diagnóstico de fallas y resolución de incidentes de aplicaciones.', false],
    ['función digital conjugada en futuro', 'También configurará aplicaciones para usuarios', false],
    ['encabezado propio con tarea digital en la línea siguiente', 'Funciones:\n- Resolución de incidentes de aplicaciones.', false],
    ['tarea nominal negada', 'Funciones: diagnóstico de fallas y no resolución de incidentes de aplicaciones.', true],
    ['futuro negado', 'No configurará aplicaciones para usuarios.', true],
    ['futuro de otro equipo', 'Otro equipo configurará aplicaciones para usuarios.', true],
    ['contraste propio explícito', 'Funciones: no incluye reparaciones y sí incluye configuración de aplicaciones.', false],
    ['mención condicional sin afirmar una tarea', 'Funciones: no incluye reparaciones y si incluye configuración de aplicaciones se revisará.', true],
    ['encabezado de otro equipo', 'Funciones de otro equipo: diagnóstico de fallas y resolución de incidentes de aplicaciones.', true],
    ['sección de otro rol', 'Otro rol:\nFunciones: resolución de incidentes de aplicaciones.', true],
    ['vuelve al rol buscado después de otro rol', 'Otro rol:\nFunciones: registro de horas. Funciones del puesto: resolución de incidentes de aplicaciones.', false],
].flatMap(([caso, funciones, valida]) => (valida ? [false] : [false, true]).map(cacheada => [caso, cacheada, funciones, valida])))
('R2/F3 %s (caché previa: %s)', async (_caso, cacheada, funciones, valida) => {
    await comprobarDecisionWork({ descripcion: `${SOPORTE_MIXTO_WORK} ${funciones}`, perfil: PERFIL,
        respuesta: RECHAZO_SOPORTE_WORK, valida, cacheada });
});

test.each([
    ['especialidad de colegas', 'TypeScript', 'Tengo colegas especialistas en TypeScript.', null, false],
    ['especialidad de un colaborador', 'TypeScript', 'Cuento con colaboradores expertos en TypeScript.', null, false],
    ['especialistas como objeto directo', 'TypeScript', 'Tengo especialistas en TypeScript.', null, false],
    ['especialidad de colegas con un verbo propio', 'TypeScript', 'Trabajo con colegas especializados en TypeScript.', null, false],
    ['formación especializada propia', 'TypeScript', 'Tengo formación especializada en TypeScript.', null, true],
    ['experiencia propia como especialista', 'TypeScript', 'Tengo experiencia como especialista en TypeScript.', null, true],
    ['mención de otra persona sin práctica propia', 'TypeScript', 'Tengo una compañera especialista en TypeScript.', 'TypeScript', false],
    ['competencia propia y relativa ajena en cita completa', 'TypeScript', 'Implementé una interfaz en TypeScript para un cliente que usa Angular.', null, true],
    ['tecnología que sólo usa el cliente', 'Angular', 'Implementé una interfaz en TypeScript para un cliente que usa Angular.', null, false],
    ['recorte de uso ajeno aunque el término aparezca antes', 'TypeScript',
        'Implementé una interfaz en TypeScript para un cliente que usa TypeScript.', 'un cliente que usa TypeScript', false],
    ['práctica propia durante un año', 'TypeScript', 'Durante 2024 implementé una interfaz en TypeScript.', null, true],
    ['práctica negada durante un año', 'TypeScript', 'Durante 2024 no implementé una interfaz en TypeScript.', null, false],
    ['intención durante un año', 'TypeScript', 'Durante 2024 planeo implementar una interfaz en TypeScript.', null, false],
].flatMap(([caso, r, prosa, cita, valida]) => (valida ? [false] : [false, true]).map(cacheada => [caso, cacheada, r, prosa, cita, valida])))
('R2/F4 %s (caché previa: %s)', async (_caso, cacheada, r, prosa, cita, valida) => {
    const descripcion = `${r} obligatorio.`;
    await comprobarDecisionWork({ descripcion, perfil: { perfil_profesional: prosa },
        respuesta: { ...APROBACION, r, o: descripcion, c: ['perfil_profesional', cita ?? prosa] }, valida, cacheada });
});

test.each([
    ['mínimo de React con ausencia en prosa', 'Mínimo de 2 años de experiencia con React', 'años de experiencia',
        'Tres años en soporte de redes. Nunca usé React.', false],
    ['mínimo inglés específico de React', '2 years of experience with React are required', 'years of experience',
        'Tres años en soporte de redes. Nunca usé React.', false],
    ['mínimo de React con carencia explícita de experiencia', 'Mínimo de 2 años de experiencia con React', 'años de experiencia',
        'Tres años en soporte de redes. Sin experiencia con React.', false],
    ['los años de soporte no acreditan el mínimo específico con React', 'Mínimo de 2 años de experiencia con React', 'años de experiencia',
        'Tres años en soporte de redes. Nunca usé React en producción.', false],
    ['los años generales no se transfieren a una práctica propia sin duración', 'Mínimo de 2 años de experiencia con React', 'años de experiencia',
        'Tengo tres años en soporte de redes. Desarrollé con React.', false],
    ['la duración propia insuficiente no alcanza el mínimo', 'Mínimo de 2 años de experiencia con React', 'años de experiencia',
        'Tengo 1,5 años de experiencia con React.', false],
    ['la duración propia alcanza el mínimo aunque no sea en producción', 'Mínimo de 2 años de experiencia con React', 'años de experiencia',
        'Tengo 2 años de experiencia con React. Nunca usé React en producción.', true],
    ['mínimo no contradicho por carencia de un colega', 'Mínimo de 2 años de experiencia con React', 'años de experiencia',
        'Tres años de experiencia con React. Una compañera nunca usó React.', true],
    ['mínimo válido con React acreditado y otra tecnología negada', 'Mínimo de 2 años de experiencia con React', 'años de experiencia',
        'Tres años de experiencia con React. Nunca usé React Native.', true],
    ['mínimo inglés de QA con ausencia ajena al requisito', '2 years of experience in QA are required', 'years of experience',
        'Tres años en QA. Nunca usé React.', true],
].flatMap(([caso, descripcion, r, prosa, valida]) => (valida ? [false] : [false, true]).map(cacheada => [caso, cacheada, descripcion, r, prosa, valida])))
('R2/F4 %s (caché previa: %s)', async (_caso, cacheada, descripcion, r, prosa, valida) => {
    await comprobarDecisionWork({ descripcion, perfil: { anios_experiencia_reales: 3, perfil_profesional: prosa },
        respuesta: { ...APROBACION, r, o: descripcion, c: ['anios_experiencia_reales', '3'] }, valida, cacheada });
});

test.each([
    ['el sujeto ajeno rige toda la coordinación', 'Funciones: otro equipo realiza diagnóstico de fallas y resolución de incidentes de aplicaciones.', true],
    ['la coma no cambia el sujeto ajeno', 'Funciones: otro equipo realiza diagnóstico de fallas, resolución de incidentes de aplicaciones.', true],
    ['el sujeto propio explícito inicia otra función', 'Funciones: otro equipo realiza diagnóstico de fallas y el puesto resolverá incidentes de aplicaciones.', false],
    ['una función ajena independiente no vuelve digital al puesto', 'Funciones: diagnóstico de fallas y otro equipo hará mantenimiento y resolución de incidentes de aplicaciones.', true],
    ['también instalará', 'También instalará aplicaciones para usuarios.', false],
    ['no instalará', 'No instalará aplicaciones para usuarios.', true],
    ['funciones nominales separadas por coma', 'Funciones: diagnóstico de fallas, resolución de incidentes de aplicaciones.', false],
    ['función nominal agregada con y también', 'Funciones: diagnóstico de fallas y también resolución de incidentes de aplicaciones.', false],
].flatMap(([caso, funciones, valida]) => [false, true].map(cacheada => [caso, cacheada, funciones, valida])))
('L68/F3 %s (caché previa: %s)', async (_caso, cacheada, funciones, valida) => {
    await comprobarDecisionWork({ descripcion: `${SOPORTE_MIXTO_WORK} ${funciones}`, perfil: PERFIL,
        respuesta: RECHAZO_SOPORTE_WORK, valida, cacheada });
});

test.each([
    ['colegas con experiencia', 'Tengo colegas con experiencia en TypeScript.'],
    ['grupo de especialistas', 'Tengo un grupo de especialistas en TypeScript.'],
].flatMap(([caso, prosa]) => [false, true].map(cacheada => [caso, cacheada, prosa])))
('L68/F4 no atribuye a la persona %s (caché previa: %s)', async (_caso, cacheada, prosa) => {
    const descripcion = 'TypeScript obligatorio.';
    await comprobarDecisionWork({ descripcion, perfil: { perfil_profesional: prosa },
        respuesta: { ...APROBACION, o: descripcion, c: ['perfil_profesional', prosa] }, valida: false, cacheada });
});

test.each([
    ['negación de uso compuesta', 'Tres años en soporte de redes. Nunca he usado React.', false],
    ['negación de uso coordinada', 'Tres años en soporte de redes. Nunca usé React ni Angular.', false],
    ['negación limitada a producción', 'Tres años trabajando con React en proyectos internos. Nunca usé React en producción.', true],
    ['negación coordinada limitada a producción', 'Tres años trabajando con React en proyectos internos. Nunca usé React ni Angular en producción.', true],
].flatMap(([caso, prosa, valida]) => [false, true].map(cacheada => [caso, cacheada, prosa, valida])))
('L68/F4 mínimo de React y %s (caché previa: %s)', async (_caso, cacheada, prosa, valida) => {
    const descripcion = 'Mínimo de 2 años de experiencia con React';
    await comprobarDecisionWork({ descripcion, perfil: { anios_experiencia_reales: 3, perfil_profesional: prosa },
        respuesta: { ...APROBACION, r: 'años de experiencia', o: descripcion, c: ['anios_experiencia_reales', '3'] }, valida, cacheada });
});

test.each([
    ['encabezado literal con tarea propia', 'Responsabilidades: configurar aplicaciones para usuarios.', false],
    ['encabezado de otro equipo con la misma tarea', 'Responsabilidades de otro equipo: configurar aplicaciones para usuarios.', true],
    ['encabezado genérico hereda sección ajena', 'Otro equipo:\nResponsabilidades: configurar aplicaciones para usuarios.', true],
    ['sujeto propio explícito bajo encabezado genérico de sección ajena',
        'Otro equipo:\nResponsabilidades: el puesto mantendrá aplicaciones.', false],
    ['bloque propio negado no cambia la sección ajena de las tareas siguientes',
        'Otro equipo:\nResponsabilidades: el puesto no atenderá usuarios, y no mantendrá aplicaciones.\n- Configurar software.', true],
    ['encabezado propio restablece el alcance', 'Otro equipo:\nResponsabilidades del puesto: configurar aplicaciones para usuarios.', false],
    ['coordinación literal con sujeto ajeno', 'Funciones: el equipo de software ajeno a esta vacante atenderá usuarios y mantendrá aplicaciones', true],
    ['misma coordinación con sujeto propio', 'Funciones: el puesto atenderá usuarios y mantendrá aplicaciones', false],
    ['coma y tres tareas conservan el sujeto ajeno',
        'Responsabilidades: el equipo de software ajeno a esta vacante atenderá usuarios, mantendrá aplicaciones y configurará software.', true],
    ['el nuevo sujeto propio cambia el alcance',
        'Responsabilidades: el equipo de software ajeno a esta vacante atenderá usuarios y el puesto mantendrá aplicaciones.', false],
    ['el nuevo sujeto ajeno no hereda el alcance propio',
        'Funciones: el puesto atenderá usuarios y el equipo de software ajeno a esta vacante mantendrá aplicaciones.', true],
    ['la negación alcanza la coordinación', 'Responsabilidades: no atenderá usuarios y no mantendrá aplicaciones.', true],
    ['el contraste afirmativo acredita tarea propia', 'Responsabilidades: no incluye atención telefónica y sí incluye mantenimiento de aplicaciones.', false],
    ['el si condicional no afirma una tarea', 'Responsabilidades: no incluye atención telefónica y si incluye mantenimiento de aplicaciones se revisará.', true],
].flatMap(([caso, funciones, valida]) => [false, true].map(cacheada => [caso, cacheada, funciones, valida])))
('R3/F3 %s (caché previa: %s)', async (_caso, cacheada, funciones, valida) => {
    await comprobarDecisionWork({ descripcion: `${SOPORTE_MIXTO_WORK} ${funciones}`, perfil: PERFIL,
        respuesta: RECHAZO_SOPORTE_WORK, valida, cacheada });
});

const MINIMO_REACT_R3 = 'Mínimo de 2 años de experiencia con React.';
const MINIMO_COORDINADO_R3 = 'Mínimo de 2 años de experiencia con React y TypeScript.';
const MINIMO_ALTERNATIVO_R3 = 'Mínimo de 2 años de experiencia con React o TypeScript.';

test.each([
    ['duración propia literal después de la tecnología', MINIMO_REACT_R3, 'Trabajé con React durante tres años.', true],
    ['verbo en tercera persona sin sujeto explícito', MINIMO_REACT_R3, 'Trabajó con React durante tres años.', false],
    ['duración propia con calificador de proyectos', MINIMO_REACT_R3, 'Trabajé con React durante tres años en proyectos internos.', true],
    ['duración propia en inglés con sujeto explícito', MINIMO_REACT_R3, 'I worked with React for three years.', true],
    ['duración propia exacta', MINIMO_REACT_R3, 'Trabajé con React durante 2 años.', true],
    ['duración propia insuficiente', MINIMO_REACT_R3, 'Trabajé con React durante 1,5 años.', false],
    ['duración de un colega', MINIMO_REACT_R3, 'Una compañera trabajó con React durante tres años.', false],
    ['negación de la práctica', MINIMO_REACT_R3, 'No trabajé con React durante tres años.', false],
    ['una fecha no demuestra duración', MINIMO_REACT_R3, 'Trabajé con React desde 2022.', false],
    ['duración en otra proposición', MINIMO_REACT_R3, 'Trabajé con React. Trabajé en soporte de redes durante tres años.', false],
    ['duración ligada al trabajo ajeno', MINIMO_REACT_R3, 'Trabajé con React para un cliente que usó React durante tres años.', false],
    ['duración explícita en meses', MINIMO_REACT_R3, 'Trabajé con React durante 24 meses.', true],
    ['duraciones parciales no acumulables sin respaldo', MINIMO_REACT_R3, 'Trabajé con React durante un año. Usé React durante doce meses.', false],
    ['duración de React Native no acredita React', MINIMO_REACT_R3, 'Trabajé con React Native durante tres años.', false],
    ['coordinación literal con negación absoluta', MINIMO_COORDINADO_R3,
        'Tres años en soporte de redes. Nunca usé React ni TypeScript.', false],
    ['duraciones propias de ambas tecnologías', MINIMO_COORDINADO_R3,
        'Trabajé con React durante tres años. Tengo 2 años de experiencia con TypeScript.', true],
    ['duración propia compartida por ambas tecnologías', MINIMO_COORDINADO_R3,
        'Trabajé con React y TypeScript durante tres años.', true],
    ['duración propia compartida no confunde React Native con React', MINIMO_COORDINADO_R3,
        'Trabajé con React Native y TypeScript durante tres años.', false],
    ['la duración de React no acredita TypeScript sin duración', MINIMO_COORDINADO_R3,
        'Trabajé con React durante tres años. Usé TypeScript.', false],
    ['la segunda duración no alcanza el mínimo', MINIMO_COORDINADO_R3,
        'Tengo tres años de experiencia con React. Tengo un año de experiencia con TypeScript.', false],
    ['la negación absoluta de la segunda capacidad contradice la aprobación', MINIMO_COORDINADO_R3,
        'Tengo tres años de experiencia con React. Tengo dos años de experiencia con TypeScript. Nunca usé TypeScript.', false],
    ['la negación limitada no invalida ambas duraciones', MINIMO_COORDINADO_R3,
        'Tengo tres años de experiencia con React. Tengo dos años de experiencia con TypeScript. Nunca usé React ni TypeScript en producción.', true],
    ['identidades con símbolos se comparan completas', 'Mínimo de 2 años de experiencia con C# y C++.',
        'Tengo tres años de experiencia con C#. Tengo tres años de experiencia con C.', false],
    ['una alternativa explícita acreditada basta', MINIMO_ALTERNATIVO_R3,
        'Tengo tres años de experiencia con React. Nunca usé TypeScript.', true],
    ['una duración simple antepuesta conserva una alternativa fuera del catálogo', 'Mínimo de 2 años de experiencia con React o Rust.',
        'Tengo tres años de experiencia con Rust.', true],
    ['ninguna alternativa acreditada', MINIMO_ALTERNATIVO_R3,
        'Tengo un año de experiencia con React. Nunca usé TypeScript.', false],
    ['mínimo genérico de QA conserva la comparación', 'Mínimo de 2 años de experiencia en QA.',
        'Tres años en QA. Nunca usé React ni TypeScript.', true],
].flatMap(([caso, descripcion, prosa, valida]) => [false, true].map(cacheada => [caso, cacheada, descripcion, prosa, valida])))
('R3/F4 %s (caché previa: %s)', async (_caso, cacheada, descripcion, prosa, valida) => {
    await comprobarDecisionWork({ descripcion, perfil: { anios_experiencia_reales: 3, perfil_profesional: prosa },
        respuesta: { ...APROBACION, r: 'experiencia', o: descripcion, c: ['anios_experiencia_reales', '3'] }, valida, cacheada });
});

test.each([
    ['duración de ambas capacidades', 'Tengo tres años de experiencia con React y TypeScript.',
        'Trabajé con React y TypeScript durante tres años.', true],
    ['React Native no equivale a React', 'Tengo tres años de experiencia con React Native y TypeScript.',
        'Trabajé con React Native y TypeScript durante tres años.', false],
    ['no hereda los años de QA', 'Tengo tres años de experiencia en QA. Usé React y TypeScript.',
        'Trabajé en QA durante tres años. Usé React y TypeScript.', false],
    ['la duración de otro actor no acredita práctica propia', 'Un colega tiene tres años de experiencia con React y TypeScript. Usé ambas.',
        'Un colega trabajó con React y TypeScript durante tres años. Usé ambas.', false],
    ['el uso en otra proposición no hereda la duración', 'Tengo tres años de experiencia con React. Usé TypeScript.',
        'Trabajé con React durante tres años. Usé TypeScript.', false],
].flatMap(([caso, antepuesta, postpuesta, valida]) => [false, true].flatMap(cacheada => [
    [caso, 'antepuesta', cacheada, antepuesta, valida], [caso, 'pospuesta', cacheada, postpuesta, valida],
])))(
    'R4/F4 %s, %s (caché previa: %s)', async (_caso, _forma, cacheada, prosa, valida) => {
        const o = MINIMO_COORDINADO_R3;
        await comprobarDecisionWork({ descripcion: o, perfil: { anios_experiencia_reales: 3, perfil_profesional: prosa },
            respuesta: { ...APROBACION, r: 'experiencia', o, c: ['anios_experiencia_reales', '3'] }, valida, cacheada });
    }
);

const MINIMO_INGLES_R5 = 'At least 2 years of experience with React and TypeScript are required.';

test.each([
    ['citas literales de Work', MINIMO_INGLES_R5,
        'I have three years of experience with React and TypeScript.', 'I worked with React and TypeScript for three years.', true],
    ['J: duración exacta en meses', MINIMO_INGLES_R5,
        'I have 24 months of experience with TypeScript and React.', 'I worked with TypeScript and React for 24 months.', true],
    ['K: un mes menos que el mínimo', MINIMO_INGLES_R5,
        'I have 23 months of experience with TypeScript and React.', 'I worked with TypeScript and React for 23 months.', false],
    ['L: duración propia en viñeta antepuesta', MINIMO_COORDINADO_R3,
        '- Tengo tres años de experiencia con React y TypeScript.', 'Trabajé con React y TypeScript durante tres años.', true],
    ['M: negación o verbo en tercera persona', MINIMO_COORDINADO_R3,
        'No tengo tres años de experiencia con React y TypeScript.', 'Trabajó con React y TypeScript durante tres años.', false],
    ['N: duración del equipo', MINIMO_INGLES_R5,
        'My team has three years of experience with React and TypeScript.', 'My team worked with React and TypeScript for three years.', false],
    ['O: JavaScript no equivale a TypeScript', MINIMO_INGLES_R5,
        'I have three years of experience with React and JavaScript.', 'I worked with React and JavaScript for three years.', false],
    ['viñetas en inglés en ambas posiciones', MINIMO_INGLES_R5,
        '* I have three years of experience with React and TypeScript.', '- I worked with React and TypeScript for three years.', true],
    ['la viñeta no cambia la negación ni la persona', MINIMO_COORDINADO_R3,
        '- No tengo tres años de experiencia con React y TypeScript.', '- Trabajó con React y TypeScript durante tres años.', false],
    ['un guion pegado o una cita no son viñetas', MINIMO_COORDINADO_R3,
        '-Tengo tres años de experiencia con React y TypeScript.', '> Trabajé con React y TypeScript durante tres años.', false],
    ['orden inverso y redacción cruzada', MINIMO_COORDINADO_R3,
        'I have three years of experience with TypeScript and React.', 'I worked with TypeScript and React for three years.', true],
    ['duración española para un mínimo inglés', MINIMO_INGLES_R5,
        'Tengo tres años de experiencia con TypeScript y React.', 'Trabajé con TypeScript y React durante tres años.', true],
    ['identidades con punto, numeral y coma', 'At least 2 years of experience with Node.js, C#, and TypeScript are required.',
        'I have three years of experience with TypeScript, C#, and Node.js.', 'I worked with TypeScript, C#, and Node.js for three years.', true],
    ['React Native no equivale a React', MINIMO_INGLES_R5,
        'I have three years of experience with React Native and TypeScript.', 'I worked with TypeScript and React Native for three years.', false],
    ['duración insuficiente de ambas tecnologías', MINIMO_INGLES_R5,
        'I have one year of experience with React and TypeScript.', 'I worked with TypeScript and React for one year.', false],
    ['no afirma ambas ramas de una disyunción', MINIMO_INGLES_R5,
        'I have three years of experience with React or TypeScript.', 'I worked with React or TypeScript for three years.', false],
    ['la duración negada no acredita experiencia', MINIMO_INGLES_R5,
        'I do not have three years of experience with React and TypeScript.', 'I did not work with React and TypeScript for three years.', false],
    ['la duración de otro actor no se atribuye a la persona', MINIMO_INGLES_R5,
        'My colleague has three years of experience with React and TypeScript.', 'My colleague worked with React and TypeScript for three years.', false],
    ['una mención en otra proposición no hereda la duración', MINIMO_INGLES_R5,
        'I have three years of experience with React. I used TypeScript.', 'I worked with React for three years. I used TypeScript.', false],
].flatMap(([caso, descripcion, antepuesta, pospuesta, valida]) => [false, true].flatMap(cacheada => [
    [caso, 'antepuesta', cacheada, descripcion, antepuesta, valida],
    [caso, 'pospuesta', cacheada, descripcion, pospuesta, valida],
])))('R5/F4 %s, %s (caché previa: %s)', async (_caso, _forma, cacheada, descripcion, prosa, valida) => {
    const r = descripcion === MINIMO_COORDINADO_R3 ? 'experiencia' : 'experience';
    await comprobarDecisionWork({ descripcion, perfil: { anios_experiencia_reales: 3, perfil_profesional: prosa },
        respuesta: { ...APROBACION, r, o: descripcion, c: ['anios_experiencia_reales', '3'] }, valida, cacheada });
});

test.each([
    ['calificador de proyecto en español',
        'Tengo tres años de experiencia con React, en proyectos internos.',
        'Trabajé con React durante tres años, en proyectos internos.', true],
    ['calificador de proyecto en inglés',
        'I have three years of experience with React, in projects for internal teams.',
        'I worked with React for three years, in projects for internal teams.', true],
    ['duración insuficiente',
        'Tengo un año de experiencia con React, en proyectos internos.',
        'Trabajé con React durante un año, en proyectos internos.', false],
    ['experiencia ajena',
        'Un colega tiene tres años de experiencia con React, en proyectos internos.',
        'Un colega trabajó con React durante tres años, en proyectos internos.', false],
    ['experiencia negada',
        'No tengo tres años de experiencia con React, en proyectos internos.',
        'No trabajé con React durante tres años, en proyectos internos.', false],
    ['el proyecto menciona React pero no acredita su uso',
        'Tengo tres años de experiencia en QA, en proyectos que mencionan React.',
        'Trabajé en QA durante tres años, en proyectos que mencionan React.', false],
    ['la coma no habilita otro complemento',
        'Tengo tres años de experiencia con React, para proyectos internos.',
        'Trabajé con React durante tres años, para proyectos internos.', false],
].flatMap(([caso, antepuesta, pospuesta, valida]) => [false, true].flatMap(cacheada => [
    [caso, 'antepuesta', cacheada, antepuesta, valida], [caso, 'pospuesta', cacheada, pospuesta, valida],
    ...(valida ? [[caso, 'antepuesta sin coma', cacheada, antepuesta.replace(',', ''), valida],
        [caso, 'pospuesta sin coma', cacheada, pospuesta.replace(',', ''), valida]] : []),
])))('R6/F4 %s, %s (caché previa: %s)', async (_caso, _forma, cacheada, prosa, valida) => {
    const o = MINIMO_REACT_R3;
    await comprobarDecisionWork({ descripcion: o, perfil: { anios_experiencia_reales: 3, perfil_profesional: prosa },
        respuesta: { ...APROBACION, r: 'experiencia', o, c: ['anios_experiencia_reales', '3'] }, valida, cacheada });
});

test.each([
    ['F6 plural con tratamiento local legado', 'Se requieren Java experience or TypeScript experience.', true],
    ['F6 singular conserva alternativa pre-IA', 'Se requiere Java experience or TypeScript experience.', false],
])('%s en la frontera pública', async (_caso, descripcion, _local) => {
    const oferta = { ...OFERTA, descripcion };
    const registrar = jest.fn();
    fetchSimulado.mockResolvedValueOnce(http({ ...APROBACION, o: descripcion }));
    const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, PERFIL, { alRegistrarEventoOferta: registrar });
    expect(resultado).toMatchObject({ match: true, porcentaje: 25, razon: 'Compatibilidad: «TypeScript».',
        firma_criterios_evaluacion: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(registrar.mock.calls).toEqual([[expect.objectContaining({ via: 'deepseek' })]]);
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('el fallo de transporte individual no devuelve un veredicto de rechazo', async () => {
    fetchSimulado.mockResolvedValueOnce({ ok: false, status: 401, headers: { get: () => null } });
    const resultado = await servicio.evaluarOferta(OFERTA, undefined, undefined, PERFIL);
    expect(resultado).toMatchObject({ match: null, porcentaje: null, error: true, codigo_error: 'HTTP_401' });
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('falta de datos del perfil no se registra como fallo técnico ni veredicto', async () => {
    fetchSimulado.mockResolvedValueOnce(http({ m: null, r: 'perfil' }));
    const lote = await servicio.evaluarOfertasPendientes([OFERTA]);
    expect(lote).toMatchObject({ aprobadas: 0, rechazadas: 0, errores: 0, metricas_lote: { decisiones_validas: 0, avisos_insuficientes: 0 } });
    expect(ofertas.actualizarEvaluacion.mock.lastCall.slice(1, 7)).toEqual([
        'pendiente', expect.stringContaining('perfil'), null, 'PERFIL_POR_CONFIRMAR', null, null,
    ]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test.each(['evaluacion-v32', 'evaluacion-v33', 'evaluacion-v34'])('una fila histórica sin cambios no vuelve a la cola: %s', async version => {
    const aviso = { ...OFERTA, descripcion: 'Sumate al equipo.' };
    const identidad = construirIdentidadEvaluacion(aviso, PERFIL, { version });
    const historica = { ...aviso, estado_evaluacion: 'pendiente', evaluacion_error_mensaje: null, fecha_evaluacion: '2026-01-01',
        razon_evaluacion: 'Falta confirmación anterior.', porcentaje_match: null, firma_criterios_evaluacion: identidad.firma_criterios_evaluacion,
        explicacion_evaluacion: { hash_oferta: identidad.hash_oferta, por_confirmar: [{ requisito: 'Dato a confirmar' }] } };
    ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([historica]);
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 0, procesadas: 0, errores: 0 });
    expect(fetchSimulado).not.toHaveBeenCalled();
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('la incertidumbre v34 conserva la huella de cola v32 y sólo vuelve tras el cambio del aviso', async () => {
    const aviso = { ...OFERTA, descripcion: 'Sumate al equipo.' };
    const identidadV32 = construirIdentidadEvaluacion(aviso, PERFIL, { version: 'evaluacion-v32' });
    const identidadV34 = construirIdentidadEvaluacion(aviso, PERFIL);
    expect(identidadV34.hash_oferta).not.toBe(identidadV32.hash_oferta);
    const guardar = ofertas.actualizarEvaluacion.getMockImplementation();
    let fila;
    ofertas.actualizarEvaluacion.mockImplementation(async (...args) => (fila = { ...aviso, ...await guardar(...args) }));
    // El selector ordinario conserva la misma exclusión por marcador que tenía v32.
    ofertas.obtenerOfertasPendientes.mockImplementation(async () => fila.evaluacion_error_mensaje === 'AVISO_INSUFICIENTE' ? [] : [fila]);
    fetchSimulado.mockResolvedValueOnce(http(INSUFICIENTE));
    const inicial = await servicio.evaluarOfertasPendientes([aviso]);
    expect(inicial).toMatchObject({ aprobadas: 0, rechazadas: 0, evaluadas: 0, errores: 0 });
    expect(fila).toMatchObject({ estado_evaluacion: 'pendiente', evaluacion_error_mensaje: 'AVISO_INSUFICIENTE',
        porcentaje_match: null, firma_criterios_evaluacion: null, explicacion_evaluacion: { hash_oferta: identidadV32.hash_oferta } });
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 0, evaluadas: 0 });
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).not.toHaveBeenCalled();

    // La edición pública de la descripción marca REEVALUACION_SOLICITADA.
    fila = { ...fila, descripcion: OFERTA.descripcion, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' };
    expect(construirIdentidadEvaluacion(fila, PERFIL, { version: 'evaluacion-v32' }).hash_oferta).not.toBe(identidadV32.hash_oferta);
    fetchSimulado.mockResolvedValueOnce(http(APROBACION));
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 1, evaluadas: 1, aprobadas: 1, errores: 0 });
    expect(fetchSimulado).toHaveBeenCalledTimes(2);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(2);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
});

test.each([
    ['rechazo', 'PHP experience is required. No PHP experience is required.', PERFIL, descripcion => ({ ...RECHAZO, o: descripcion })],
    ['rechazo por negación sola', 'No prior PHP experience is required.', PERFIL, descripcion => ({ ...RECHAZO, r: descripcion, o: descripcion })],
    ['aprobación', `Node.js experience is required. ${OFERTA.descripcion}`, PERFIL_SIN_NODE, () => APROBACION],
    ['aprobación incompatible con una lista', OFERTA.descripcion, PERFIL_SIN_NODE, () => APROBACION, { requirements: 'Node.js' }],
    ...[
        ['No prior TypeScript experience is required.', 'No prior TypeScript experience is required.'],
        ['No experience with TypeScript is required.', 'No experience with TypeScript is required.'],
        ['No TypeScript experience is required.', 'TypeScript'],
        ['TypeScript experience is required. No TypeScript experience is required.', 'No TypeScript experience is required.'],
        ['TypeScript experience is required. No prior TypeScript experience is required.', 'No prior TypeScript experience is required.'],
        ['Experience with TypeScript is required. No experience with TypeScript is required.', 'No experience with TypeScript is required.'],
    ].map(([descripcion, o]) => [`aprobación por requisito negado: ${descripcion} (cita «${o}»)`, descripcion,
        PERFIL, () => ({ ...APROBACION, o })]),
])('no reutiliza ni vuelve a firmar una entrada v33 de %s contradictoria', async (_caso, descripcion, perfil, crearRespuesta, datos_crudos = undefined) => {
    const oferta = { ...OFERTA, descripcion, ...(datos_crudos ? { datos_crudos } : {}) };
    const respuesta = crearRespuesta(descripcion);
    const identidad = construirIdentidadEvaluacion(oferta, perfil);
    const firma = identidad.firma_criterios_evaluacion;
    const cacheado = { ...legado(respuesta, respuesta.m ? 'cumplidos' : 'exclusiones', 'Decisión contradictoria previa.'),
        firma_criterios_evaluacion: firma };
    ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([oferta]);
    cache.buscarCache.mockResolvedValueOnce(cacheado);
    fetchSimulado.mockResolvedValueOnce(http(respuesta));
    const lote = await servicio.evaluarOfertasPendientes(undefined, null, { preferenciasFijadas: perfil });
    const razon = 'DeepSeek devolvió una evaluación sin estructura o respaldo válido.';
    expect(cache.buscarCache).toHaveBeenCalledWith(identidad.hash_oferta, firma, identidad.criterios.modelo);
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(lote).toMatchObject({ evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1, detalle: [{ estado: 'pendiente', error: true, razon }],
        metricas_lote: { cache_hits: 0, decisiones_validas: 0, intentos_http: 1, fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 } } });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(196, 'pendiente', razon, null, razon, null, null, null,
        ...guardiaOferta(oferta));
    expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test.each([['persiste', false], ['supersedida', true]])('caché v32 no se reutiliza; %s antes de publicar caché nuevo', async (_caso, supersedida) => {
    const anterior = construirIdentidadEvaluacion(OFERTA, PERFIL, { version: 'evaluacion-v32' });
    await cache.guardarCache(anterior.hash_oferta, anterior.firma_criterios_evaluacion, anterior.criterios.modelo, {
        match: false, porcentaje: 90, razon: 'Resultado histórico', firma_criterios_evaluacion: anterior.firma_criterios_evaluacion,
    });
    cache.guardarCache.mockClear();
    fetchSimulado.mockResolvedValueOnce(http(APROBACION));
    const guardarOferta = ofertas.actualizarEvaluacion.getMockImplementation();
    ofertas.actualizarEvaluacion.mockImplementationOnce(async (...args) => {
        expect(cache.guardarCache).not.toHaveBeenCalled();
        return supersedida ? null : guardarOferta(...args);
    });
    const lote = await servicio.evaluarOfertasPendientes();
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion.mock.lastCall.slice(-2)).toEqual([OFERTA.descripcion, OFERTA.descripcion_modificada_en]);
    expect(lote).toMatchObject({ aprobadas: supersedida ? 0 : 1, rechazadas: 0, errores: 0, supersedidas: supersedida ? 1 : 0 });
    expect(cache.guardarCache).toHaveBeenCalledTimes(supersedida ? 0 : 1);
    expect(almacen.size).toBe(supersedida ? 1 : 2);
    if (!supersedida) {
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, metricas_lote: { cache_hits: 1 } });
        expect(fetchSimulado).toHaveBeenCalledTimes(1);
        expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    }
});

test('una escritura de oferta fallida detiene el lote sin publicar la decisión en caché', async () => {
    fetchSimulado.mockResolvedValueOnce(http(APROBACION));
    ofertas.actualizarEvaluacion.mockRejectedValueOnce(new Error('Falla sintética al escribir'));
    await expect(servicio.evaluarOfertasPendientes()).rejects.toThrow('Falla sintética al escribir');
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(servicio.obtenerProgresoEvaluacion()).toMatchObject({ estado: 'error', evaluadas: 0, aprobadas: 0, rechazadas: 0 });
});

test('evaluarOferta en lectura no persiste ni publica una evaluación nueva en caché', async () => {
    fetchSimulado.mockResolvedValueOnce(http(APROBACION));
    await expect(servicio.evaluarOferta(OFERTA, undefined, undefined, PERFIL)).resolves.toMatchObject({ match: true, porcentaje: 25 });
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('un pendiente v32 firmado intacto se sigue leyendo y no vuelve a la cola', async () => {
    const identidad = construirIdentidadEvaluacion(OFERTA, PERFIL, { version: 'evaluacion-v32' });
    const historica = { ...OFERTA, fecha_evaluacion: '2026-01-02', razon_evaluacion: 'Motivo histórico',
        firma_criterios_evaluacion: identidad.firma_criterios_evaluacion,
        explicacion_evaluacion: { por_confirmar: [{ requisito: 'Dato pendiente' }], hash_oferta: identidad.hash_oferta } };
    expect(obtenerSituacionEvaluacion(historica)).toBe('por_confirmar');
    ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([historica]);
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ total: 0, aprobadas: 0, rechazadas: 0, errores: 0 });
    expect(fetchSimulado).not.toHaveBeenCalled();
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('correctivo JSON acotado, uso acumulado y fallo persistente sin sobrescribir el veredicto previo', async () => {
    const previa = { ...OFERTA, estado_evaluacion: 'aprobada', fecha_evaluacion: '2026-01-02', razon_evaluacion: 'Resultado previo' };
    ofertas.registrarErrorEvaluacion.mockResolvedValueOnce(previa);
    fetchSimulado.mockResolvedValueOnce(http('{')).mockResolvedValueOnce(http('{'));
    const lote = await servicio.evaluarOfertasPendientes([previa]);
    expect(fetchSimulado).toHaveBeenCalledTimes(2);
    expect(lote).toMatchObject({ aprobadas: 0, rechazadas: 0, errores: 1, metricas_lote: {
        intentos_http: 2, fallos_por_intento_por_causa: { JSON_INVALIDO: 2 }, fallos_finales_por_causa: { JSON_INVALIDO: 1 },
        uso_disponible: { tokens_entrada: 200, tokens_salida: 40, tokens_razonamiento: 10 },
    } });
    expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledWith(196, expect.stringContaining('objeto JSON válido'), OFERTA.descripcion, OFERTA.descripcion_modificada_en);
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('una cancelación en vuelo no escribe, no cachea ni inicia un segundo intento', async () => {
    let consultar;
    const enVuelo = new Promise(resolve => { consultar = resolve; });
    let responder;
    fetchSimulado.mockImplementationOnce(async () => new Promise(resolve => { responder = resolve; consultar(); }));
    const trabajo = servicio.evaluarOfertasPendientes([OFERTA]);
    await enVuelo;
    await servicio.cancelarEvaluacionPendiente();
    responder(http(APROBACION));
    expect(await trabajo).toMatchObject({ aprobadas: 0, rechazadas: 0, errores: 0, metricas_lote: { decisiones_validas: 0, intentos_http: 1 } });
    expect(fetchSimulado).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

describe('Issue #204 — Diagnóstico de primera causa, alcance ES/EN y experiencia profesional', () => {
    const CAMARERO_NECESITAMOS = { m: false, p: 0, r: 'Camarero', o: 'Necesitamos un Camarero para servir mesas.', c: null };
    const CAMARERO_BUSCAMOS = { m: false, p: 0, r: 'Camarero', o: 'Buscamos un Camarero para servir mesas.', c: null };

    test.each([
        ['stop + objeto vacío', OFERTA, '{}', PERFIL, 'forma', 'claves_ausentes'],
        ['claves extra simples', OFERTA, { ...APROBACION, explicacion: 'extra' }, PERFIL, 'forma', 'claves_extra'],
        ['claves extra con objeto anidado', OFERTA, { ...APROBACION, explicacion: { a: 1 } }, PERFIL, 'forma', 'claves_extra'],
        ['claves duplicadas en raíz', OFERTA, JSON.stringify(APROBACION).replace('"m":true', '"m":false,"m":true'), PERFIL, 'forma', 'claves_duplicadas'],
        ['puntaje fuera de rango', OFERTA, { ...APROBACION, p: 101 }, PERFIL, 'forma', 'tipo_o_rango_invalido'],
        ['match no booleano', OFERTA, { ...APROBACION, m: 'true' }, PERFIL, 'forma', 'tipo_o_rango_invalido'],
        ['diagnóstico con fuente inválida', OFERTA, { m: null, r: 'otro' }, PERFIL, 'forma', 'diagnostico_invalido'],
        ['motivo parafraseado no contenido en cita', OFERTA, { ...APROBACION, r: 'TS' }, PERFIL, 'motivo', 'motivo_no_en_cita'],
        ['cita de oferta ajena o inventada', OFERTA, { ...APROBACION, o: 'TypeScript inventado para el aviso.' }, PERFIL, 'cita_oferta', 'cita_oferta_no_localizada'],
        ['perfil ausente en aprobación', OFERTA, { ...APROBACION, c: null }, PERFIL, 'cita_perfil', 'cita_perfil_ausente_en_aprobacion'],
        ['campo de perfil no permitido', OFERTA, { ...APROBACION, c: ['zonas_preferidas', 'CABA'] }, PERFIL, 'cita_perfil', 'cita_perfil_campo_invalido'],
        ['valor de perfil no acreditado', OFERTA, { ...APROBACION, c: ['stack_tecnologico', 'Kotlin'] }, PERFIL, 'cita_perfil', 'cita_perfil_sin_respaldo'],
        ['alcance sin respaldo en rechazo c:null', OFERTA_PHP, { ...RECHAZO, c: null }, PERFIL, 'alcance_semantica', 'alcance_o_politica_sin_respaldo'],
    ])('instrumenta primera causa cerrada para %s sin filtrar datos privados', async (_caso, oferta, respuesta, perfil, categoria, regla) => {
        const ofertaPrivada = { ...oferta, descripcion: oferta.descripcion };
        const perfilPrivado = { ...perfil, nombre: 'NOMBRE_PRIVADO_204' };
        fetchSimulado.mockResolvedValueOnce(http(respuesta));
        const lote = await servicio.evaluarOfertasPendientes([ofertaPrivada], null, { preferenciasFijadas: perfilPrivado });
        expect(fetchSimulado).toHaveBeenCalledTimes(1);
        expect(lote).toMatchObject({
            aprobadas: 0,
            rechazadas: 0,
            errores: 1,
            metricas_lote: {
                decisiones_validas: 0,
                intentos_http: 1,
                reintentos_http: 0,
                intentos_correctivos: 0,
                fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                rechazos_contrato_por_categoria: { [categoria]: 1 },
                rechazos_contrato_por_regla: { [regla]: 1 },
            },
        });
        expect(lote.metricas_lote.correlacion_lote).toMatch(/^[a-f0-9]{16}$/);
        expect(lote.metricas_lote.version_contrato).toBe('evaluacion-v35');
        expect(console.error).toHaveBeenCalledWith('[Evaluación] Fallo técnico de IA', expect.objectContaining({
            codigo: 'RESPUESTA_INVALIDA',
            version_contrato: 'evaluacion-v35',
            correlacion_id: expect.stringMatching(/^[a-f0-9]{16}$/),
            correlacion_lote: lote.metricas_lote.correlacion_lote,
            fase_rechazo: expect.stringMatching(/^(?:lectura_contrato|validacion_evidencia|alcance_semantica|normalizacion_final)$/),
            categoria_rechazo: categoria,
            regla_rechazo: regla,
        }));
        const eventoFallo = console.error.mock.calls.find(c => c[0] === '[Evaluación] Fallo técnico de IA')?.[1];
        expect(eventoFallo).not.toHaveProperty('oferta_id');
        const logSerializado = JSON.stringify(console.error.mock.calls);
        expect(logSerializado).not.toMatch(/NOMBRE_PRIVADO_204|TypeScript|PHP|clave-sintetica-196|Bearer/);
        expect(cache.guardarCache).not.toHaveBeenCalled();
    });

    test.each([
        ['par exacto: Necesitamos un Camarero', CAMARERO_NECESITAMOS],
        ['control equivalente: Buscamos un Camarero', CAMARERO_BUSCAMOS],
        ['Se necesita un Camarero', { m: false, p: 0, r: 'Camarero', o: 'Se necesita un Camarero para servir mesas.', c: null }],
        ['Estamos buscando un Camarero', { m: false, p: 0, r: 'Camarero', o: 'Estamos buscando un Camarero para servir mesas.', c: null }],
        ['Solicitamos un Camarero', { m: false, p: 0, r: 'Camarero', o: 'Solicitamos un Camarero para servir mesas.', c: null }],
        ['EN: We need a Waiter', { m: false, p: 0, r: 'Waiter', o: 'We need a Waiter to serve tables.', c: null }],
        ['EN: We are looking for a Waiter', { m: false, p: 0, r: 'Waiter', o: 'We are looking for a Waiter to serve tables.', c: null }],
        ['EN: This position is for a Waiter', { m: false, p: 0, r: 'Waiter', o: 'This position is for a Waiter to serve tables.', c: null }],
        ['EN: We need IT Support to repair computers', { m: false, p: 0, r: 'IT Support', o: 'We need IT Support to repair computers.', c: null }],
    ])('acepta alcance no compatible respaldado (%s)', async (_caso, respuesta) => {
        const oferta = { ...OFERTA, descripcion: respuesta.o };
        const razon = `Alcance del rol: «${respuesta.r}».`;
        fetchSimulado.mockResolvedValueOnce(http(respuesta));
        const lote = await servicio.evaluarOfertasPendientes([oferta]);
        expect(lote).toMatchObject({
            evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0,
            detalle: [{ estado: 'rechazada', razon, error: false }],
            metricas_lote: { decisiones_validas: 1, intentos_http: 1 },
        });
        expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['ES desarrollador que crea software para Camarero', 'Necesitamos un desarrollador para crear software para un Camarero.', 'Camarero'],
        ['EN developer building software for Waiter', 'We need a software developer to build software for a Waiter.', 'Waiter'],
        ['EN looking for developer for Waiter apps', 'We are looking for a developer to create applications for a Waiter.', 'Waiter'],
        ['ES verbo genérico trabajar', 'Necesitamos un Camarero para trabajar en nuestra empresa.', 'Camarero'],
        ['EN generic verb work', 'We need a Waiter to work at our company.', 'Waiter'],
        ['EN generic verb join', 'We need a Waiter to join our team.', 'Waiter'],
        ['EN destination without task', 'We need a Waiter for our company.', 'Waiter'],
        ['EN incidental mention', 'Our team has a Waiter.', 'Waiter'],
        ['EN waiter plus digital task', 'We need a Waiter to serve tables. The role also maintains applications.', 'Waiter'],
        ['EN IT Support maintaining applications', 'We need IT Support to maintain applications.', 'IT Support'],
    ])('contracontrol alcance (%s) permanece como RESPUESTA_INVALIDA', async (_caso, descripcion, r) => {
        const oferta = { ...OFERTA, descripcion };
        fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o: descripcion, c: null }));
        const lote = await servicio.evaluarOfertasPendientes([oferta]);
        expect(lote).toMatchObject({
            aprobadas: 0, rechazadas: 0, errores: 1,
            metricas_lote: {
                decisiones_validas: 0,
                intentos_http: 1,
                fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                rechazos_contrato_por_categoria: { alcance_semantica: 1 },
            },
        });
        expect(cache.guardarCache).not.toHaveBeenCalled();
    });

    test.each([
        ['EN sin professional (aprueba con 4 >= 3)', 'At least 3 years of experience.', 'experience', 4, true, true],
        ['EN con professional (aprueba con 4 >= 3)', 'At least 3 years of professional experience.', 'experience', 4, true, true],
        ['EN sin professional (rechaza con 1 < 3)', 'At least 3 years of experience.', 'experience', 1, false, true],
        ['EN con professional (rechaza con 1 < 3)', 'At least 3 years of professional experience.', 'experience', 1, false, true],
        ['EN con professional (control negativo aprueba 1 < 3)', 'At least 3 years of professional experience.', 'experience', 1, true, false],
        ['EN con professional (control negativo rechaza 4 >= 3)', 'At least 3 years of professional experience.', 'experience', 4, false, false],
        ['Minimum of 3 years of professional experience', 'Minimum of 3 years of professional experience.', 'experience', 1, false, true],
        ['3+ years of professional experience required', '3+ years of professional experience required.', 'experience', 1, false, true],
        ['5 years of professional experience is required', '5 years of professional experience is required.', 'experience', 2, false, true],
        ['5 years of professional experience in backend development is required', '5 years of professional experience in backend development is required.', 'experience', 2, false, true],
        ['preferido: 3+ years preferred no rechaza', '3+ years of professional experience preferred.', 'experience', 1, false, false],
        ['preferido: Ideally at least 3 years no rechaza', 'Ideally at least 3 years of professional experience.', 'experience', 1, false, false],
        ['preferido: Idealmente al menos 3 años no rechaza', 'Idealmente al menos 3 años de experiencia.', 'años', 1, false, false],
        ['preferido: is a plus no rechaza', '3+ years of professional experience is a plus.', 'experience', 1, false, false],
        ['negado: is not required no rechaza', 'At least 3 years of professional experience is not required.', 'experience', 1, false, false],
        ['sujeto narrativo empresa (rechaza)', 'Our company has 5+ years of professional experience.', 'experience', 1, false, false],
        ['sujeto narrativo empresa (aprueba)', 'Our company has 5+ years of professional experience.', 'experience', 6, true, false],
        ['requisito de otro rol no rechaza', 'At least 3 years of professional experience for other roles.', 'experience', 1, false, false],
    ])('experiencia: %s', async (_caso, descripcion, r, anios, m, debeAceptar) => {
        const oferta = { ...OFERTA, descripcion };
        const perfil = { anios_experiencia_reales: anios };
        fetchSimulado.mockResolvedValueOnce(http({ m, p: m ? 25 : 90, r, o: descripcion, c: ['anios_experiencia_reales', String(anios)] }));
        const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
        if (debeAceptar) {
            expect(lote).toMatchObject({ evaluadas: 1, aprobadas: Number(m), rechazadas: Number(!m), errores: 0 });
            expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        } else {
            expect(lote).toMatchObject({
                evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                metricas_lote: { fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 } },
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
        }
    });

    test.each([
        ['EN At least 2 years professional with React (sólo años generales)', 'At least 2 years of professional experience with React.', 'experience', 'Tres años en soporte de redes.', false],
        ['EN 3+ years professional in React (sólo años generales)', '3+ years of professional experience in React.', 'experience', 'Tres años en soporte de redes.', false],
        ['ES Mínimo 2 años profesional con React (sólo años generales)', 'Mínimo de 2 años de experiencia profesional con React.', 'experiencia', 'Tres años en soporte de redes.', false],
        ['EN At least 2 years professional with React (duración propia)', 'At least 2 years of professional experience with React.', 'experience', 'I have three years of experience with React.', true],
        ['EN general At least 2 years professional (sin tecnología)', 'At least 2 years of professional experience.', 'experience', '', true],
    ])('general vs específica con calificativo profesional: %s', async (_caso, descripcion, r, prosa, debeAceptar) => {
        const oferta = { ...OFERTA, descripcion };
        const perfil = { anios_experiencia_reales: 3, ...(prosa ? { perfil_profesional: prosa } : {}) };
        fetchSimulado.mockResolvedValueOnce(http({ m: true, p: 25, r, o: descripcion, c: ['anios_experiencia_reales', '3'] }));
        const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
        if (debeAceptar) {
            expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 1, rechazadas: 0, errores: 0 });
            expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            expect(await servicio.evaluarOferta(oferta, undefined, undefined, perfil)).toMatchObject({ match: true, porcentaje: 25 });
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
        } else {
            expect(lote).toMatchObject({
                evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                metricas_lote: {
                    fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                    rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                    rechazos_contrato_por_regla: { aprobacion_experiencia_especifica: 1 },
                },
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
        }
    });

    describe('Codex Ronda 1 (PR #206) — 4 hallazgos P2', () => {
        test.each([
            ['F1 software developer EN con artículo', 'We need a software developer to implement features.', 'software developer'],
            ['F1 IT Support EN sin reparación física', 'We need IT Support to help users.', 'IT Support'],
        ])('%s se rechaza como RESPUESTA_INVALIDA (alcance_semantica)', async (_caso, descripcion, r) => {
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o: descripcion, c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta]);
            expect(lote).toMatchObject({
                evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                metricas_lote: {
                    fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                    rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                },
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
        });

        test.each([
            ['F2 required by our company (1 < 3)', 'At least 3 years of experience is required by our company.', 1, false, true, null],
            ['F2 to join our team (1 < 3)', 'At least 3 years of experience to join our team.', 1, false, true, null],
            ['F2 company history + requires at least 3 (1 < 3)', 'Our company has 10 years of history and requires at least 3 years of experience.', 1, false, true, null],
            ['F2 control empresa con 5+ años', 'Our company has 5+ years of professional experience.', 1, false, false, 'cita_perfil_experiencia_no_excluyente'],
            ['F2 control mentor con 5+ años', 'Mentor with 5+ years of experience.', 1, false, false, 'cita_perfil_experiencia_no_excluyente'],
            ['F4 decimal 2.5 con punto (rechaza 3 >= 2.5)', '2.5 años de experiencia laboral formal excluyentes.', 3, false, false, 'cita_perfil_experiencia_invalida'],
            ['F4 decimal 2,5 con coma (rechaza 3 >= 2.5)', '2,5 años de experiencia laboral formal excluyentes.', 3, false, false, 'cita_perfil_experiencia_invalida'],
            ['F4 decimal 2.5 con punto (aprueba 3 >= 2.5)', '2.5 años de experiencia laboral formal excluyentes.', 3, true, true, null],
            ['F4 decimal 2.5 con punto (rechaza 2 < 2.5)', '2.5 años de experiencia laboral formal excluyentes.', 2, false, true, null],
            ['F4 EN decimal 2.5 professional (rechaza 3 >= 2.5)', '2.5 years of professional experience is required.', 3, false, false, 'cita_perfil_experiencia_invalida'],
            ['F4 rango 2-5 no extrae 5', '2-5 years of experience is required.', 3, false, false, 'cita_perfil_experiencia_invalida'],
        ])('experiencia Codex: %s', async (_caso, descripcion, anios, m, debeAceptar, reglaEsperada) => {
            const oferta = { ...OFERTA, descripcion };
            const perfil = { anios_experiencia_reales: anios };
            const r = /años/.test(descripcion) ? 'años de experiencia' : 'experience';
            fetchSimulado.mockResolvedValueOnce(http({ m, p: m ? 25 : 90, r, o: descripcion, c: ['anios_experiencia_reales', String(anios)] }));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: Number(m), rechazadas: Number(!m), errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        ...(reglaEsperada ? { rechazos_contrato_por_regla: { [reglaEsperada]: 1 } } : {}),
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });

        test.each([
            ['F3 ES preferido', 'PHP es obligatorio y TypeScript es preferido.'],
            ['F3 EN is a bonus', 'PHP is required and TypeScript is a bonus.'],
            ['F3 ES se valora', 'PHP es obligatorio y se valora TypeScript.'],
        ])('%s no anula obligación de PHP en fresco ni en caché', async (_caso, descripcion) => {
            const oferta = { ...OFERTA, descripcion };
            const perfil = { stack_tecnologico: ['TypeScript'], conocimientos_ausentes: ['PHP'] };
            const respuesta = { m: true, p: 25, r: 'TypeScript', o: descripcion, c: ['stack_tecnologico', 'TypeScript'] };
            const identidad = construirIdentidadEvaluacion(oferta, perfil);
            const razon = 'Compatibilidad: «TypeScript».';
            cache.buscarCache.mockResolvedValueOnce({
                match: true, porcentaje: 25, razon,
                firma_criterios_evaluacion: identidad.firma_criterios_evaluacion,
                explicacion: { cumplidos: [{ requisito: 'TypeScript', tipo: 'desconocido', evidencia_oferta: descripcion, evidencia_perfil: 'TypeScript', explicacion: razon }] },
            });
            fetchSimulado.mockResolvedValueOnce(http(respuesta));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            expect(lote).toMatchObject({
                evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                metricas_lote: {
                    cache_hits: 0,
                    fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                    rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                    rechazos_contrato_por_regla: { aprobacion_obligacion_incompatible: 1 },
                },
            });
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(cache.guardarCache).not.toHaveBeenCalled();
        });
    });

    describe('Codex Ronda 2 (PR #206) — 2 hallazgos P2', () => {
        test.each([
            ['R2-F1 mínimo obligatorio con deseable independiente EN', 'At least 3 years of experience is required and React is preferred.', 1, false, true],
            ['R2-F1 mínimo obligatorio con deseable independiente ES', 'Al menos 3 años de experiencia y React es deseable.', 1, false, true],
            ['R2-F1 control deseable propio de experiencia', 'At least 3 years of experience is preferred.', 1, false, false],
            ['R2-F1 control obligatorio con otro obligatorio y deseable al final', 'At least 3 years of experience is required, TypeScript is required, and React is preferred.', 1, false, true],
        ])('%s', async (_caso, descripcion, anios, m, debeAceptar) => {
            const oferta = { ...OFERTA, descripcion };
            const perfil = { anios_experiencia_reales: anios };
            const r = /años/.test(descripcion) ? 'años de experiencia' : 'experience';
            fetchSimulado.mockResolvedValueOnce(http({ m, p: m ? 25 : 90, r, o: descripcion, c: ['anios_experiencia_reales', String(anios)] }));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: Number(m), rechazadas: Number(!m), errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_regla: { cita_perfil_experiencia_no_excluyente: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });

        test.each([
            ['R2-F2 frontend developer', 'We need a frontend developer to implement features.', 'frontend developer'],
            ['R2-F2 web developer', 'We need a web developer to build applications.', 'web developer'],
            ['R2-F2 backend engineer', 'We need a backend engineer to design APIs.', 'backend engineer'],
            ['R2-F2 full stack developer', 'We are looking for a full stack developer to build products.', 'full stack developer'],
            ['R2-F2 desarrollador frontend', 'Necesitamos un desarrollador frontend para crear interfaces.', 'desarrollador frontend'],
        ])('%s se rechaza como RESPUESTA_INVALIDA (alcance_semantica)', async (_caso, descripcion, r) => {
            const oferta = { ...OFERTA, descripcion };
            const perfil = { stack_tecnologico: ['TypeScript'], perfil_profesional: 'Soy desarrollador frontend con TypeScript.' };
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o: descripcion, c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            expect(lote).toMatchObject({
                evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                metricas_lote: {
                    fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                    rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                },
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
        });
    });

    describe('Codex Ronda 3 (PR #206) — 2 hallazgos P2', () => {
        test.each([
            ['R3-F1 IT Support EN repair + maintain applications', 'We need IT Support to repair computers and maintain applications.', 'IT Support', false],
            ['R3-F1 IT Support EN repair + provide software support', 'We need IT Support to repair computers and provide software support.', 'IT Support', false],
            ['R3-F1 IT Support EN repair + will maintain applications', 'We need IT Support to repair computers and will maintain applications.', 'IT Support', false],
            ['R3-F1 control EN negado with and not', 'We need IT Support to repair computers and not maintain applications.', 'IT Support', true],
            ['R3-F1 control EN negado with without', 'We need IT Support to repair computers without software support.', 'IT Support', true],
            ['R3-F1 control EN otro equipo en otra oración', 'We need IT Support to repair computers. Another team maintains applications.', 'IT Support', true],
            ['R3-F1 control EN sección otro equipo', 'We need IT Support to repair computers.\nOther team:\nResponsibilities: maintain applications.', 'IT Support', true],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const oferta = { ...OFERTA, descripcion };
            const o = debeAceptar && (descripcion.includes('\n') || descripcion.includes('Another team'))
                ? 'We need IT Support to repair computers.'
                : descripcion;
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o, c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta]);
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });

        test.each([
            ['R3-F2 ES business developer', 'Buscamos un business developer para vender seguros.', 'business developer', true],
            ['R3-F2 EN business developer', 'We need a business developer to sell insurance.', 'business developer', true],
            ['R3-F2 ES desarrollador de negocios', 'Buscamos un desarrollador de negocios para vender seguros.', 'desarrollador de negocios', true],
            ['R3-F2 control frontend developer', 'We need a frontend developer to implement features.', 'frontend developer', false],
            ['R3-F2 control junior react developer', 'We need a junior react developer to implement features.', 'junior react developer', false],
            ['R3-F2 control backend engineer', 'We need a backend engineer to design APIs.', 'backend engineer', false],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o: descripcion, c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta]);
            if (debeAceptar) {
                expect(lote).toMatchObject({
                    evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0,
                    detalle: [{ estado: 'rechazada', razon: `Alcance del rol: «${r}».`, error: false }],
                });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });
    });

    describe('Codex Ronda 4 (PR #206) — 2 hallazgos P2', () => {
        test.each([
            ['R4-F1 deseable antes del mínimo EN', 'React is preferred and at least 3 years of experience is required.', 1, false, true],
            ['R4-F1 deseable con coma antes del mínimo EN', 'React is preferred, and at least 3 years of experience is required.', 1, false, true],
            ['R4-F1 deseable antes del mínimo ES', 'React es deseable y al menos 3 años de experiencia son obligatorios.', 1, false, true],
            ['R4-F1 control ideally propio sigue rechazando', 'Ideally at least 3 years of experience is required.', 1, false, false],
            ['R4-F1 control preferred propio sigue rechazando', 'React is preferred and at least 3 years of experience is preferred.', 1, false, false],
        ])('%s', async (_caso, descripcion, anios, m, debeAceptar) => {
            const oferta = { ...OFERTA, descripcion };
            const perfil = { anios_experiencia_reales: anios };
            const r = /años/.test(descripcion) ? 'años de experiencia' : 'experience';
            fetchSimulado.mockResolvedValueOnce(http({ m, p: m ? 25 : 90, r, o: descripcion, c: ['anios_experiencia_reales', String(anios)] }));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: Number(m), rechazadas: Number(!m), errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_regla: { cita_perfil_experiencia_no_excluyente: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });

        test.each([
            ['R4-F2 ES negación seguida de y además mantener aplicaciones', 'Buscamos soporte IT para reparar computadoras y no instalar hardware y además mantener aplicaciones.', 'soporte IT', false],
            ['R4-F2 ES negación seguida de y también brindar soporte de software', 'Buscamos soporte IT para reparar computadoras y no instalar hardware y también brindar soporte de software.', 'soporte IT', false],
            ['R4-F2 EN negation followed by and also maintain applications', 'We need IT Support to repair computers and not install hardware and also maintain applications.', 'IT Support', false],
            ['R4-F2 control ES negación persistente', 'Buscamos soporte IT para reparar computadoras y no instalar hardware ni mantener aplicaciones.', 'soporte IT', true],
            ['R4-F2 control EN negación persistente', 'We need IT Support to repair computers and not install hardware and not maintain applications.', 'IT Support', true],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o: descripcion, c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta]);
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });
    });

    describe('Codex Ronda 5 (PR #206) — 2 hallazgos P2', () => {
        test('R5-F1 encabezado inglés propio restablece seccionAjena tras sección ajena', async () => {
            const descripcion = 'We need IT Support to repair computers. Duties for other teams: install hardware. Responsibilities of this role: maintain applications.';
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r: 'IT Support', o: 'We need IT Support to repair computers.', c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta]);
            expect(lote).toMatchObject({
                evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                metricas_lote: {
                    fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                    rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                },
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
        });

        test.each([
            ['R5-F2 junior IT Support help users', 'We need junior IT Support to help users.', 'IT Support', false],
            ['R5-F2 entry level IT Support assist users', 'We need entry level IT Support to assist users.', 'IT Support', false],
            ['R5-F2 control junior IT Support repair computers', 'We need junior IT Support to repair computers.', 'IT Support', true],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o: descripcion, c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta]);
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });
    });

    describe('Work Ronda 1 (PR #206) — 5 hallazgos (2 P1, 3 P2)', () => {
        test.each([
            ['W1-F1 EN is not a requirement', 'At least 3 years of professional experience is not a requirement.', 'experience', false],
            ['W1-F1 EN isn\'t a requirement', 'At least 3 years of professional experience isn\'t a requirement.', 'experience', false],
            ['W1-F1 ES no es un requisito', 'Al menos 3 años de experiencia profesional no es un requisito.', 'experiencia', false],
            ['W1-F1 EN would be advantageous', 'At least 3 years of professional experience would be advantageous.', 'experience', false],
            ['W1-F1 EN would be beneficial', 'At least 3 years of professional experience would be beneficial.', 'experience', false],
            ['W1-F1 EN is appreciated (copula no obligatoria)', 'At least 3 years of professional experience is appreciated.', 'experience', false],
            ['W1-F1 control EN is required', 'At least 3 years of professional experience is required.', 'experience', true],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const perfil = {
                ...PERFIL,
                anios_experiencia_reales: 1,
                perfil_profesional: 'Desarrollador web con un año de experiencia.',
            };
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({
                m: false, p: 0, r, o: descripcion, c: ['anios_experiencia_reales', '1'],
            }));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { cita_perfil: 1 },
                        rechazos_contrato_por_regla: { cita_perfil_experiencia_no_excluyente: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });

        test.each([
            ['W1-F2 Junior QA Analyst', 'We need a Junior QA Analyst to execute test plans.', 'QA Analyst', false],
            ['W1-F2 Trainee QA Engineer', 'We need a Trainee QA Engineer to execute test plans.', 'QA Engineer', false],
            ['W1-F2 Manual QA Tester', 'We need a Manual QA Tester to execute test plans.', 'QA Tester', false],
            ['W1-F2 IT Support list with maintain applications', 'We need IT Support to repair computers, maintain applications, and install hardware.', 'IT Support', false],
            ['W1-F2 control IT Support physical-only list', 'We need IT Support to repair computers, install hardware, and fix printers.', 'IT Support', true],
            ['W1-F2 control IT Support negated digital item in list', 'We need IT Support to repair computers, not maintain applications, and install hardware.', 'IT Support', true],
            ['W1-F2 control IT Support with other team digital task', 'We need IT Support to repair computers. Duties for other teams: maintain applications.', 'IT Support', true],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o: descripcion, c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta]);
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });

        test.each([
            ['W1-F3 3 palabras a la derecha', 'At least 3 years of experience is required and React Native knowledge is preferred.', true],
            ['W1-F3 4 palabras a la derecha', 'At least 3 years of experience is required and familiarity with React Native is preferred.', true],
            ['W1-F3 3 palabras a la izquierda', 'React Native knowledge is preferred and at least 3 years of experience is required.', true],
            ['W1-F3 would be advantageous a la derecha', 'At least 3 years of experience is required and experience with React Native would be advantageous.', true],
            ['W1-F3 we prefer a la derecha', 'At least 3 years of experience is required, and we prefer React Native knowledge.', true],
            ['W1-F3 control compuesto sin predicado propio sigue siendo no excluyente', 'At least 3 years of experience in React Native and Node.js is preferred.', false],
        ])('%s', async (_caso, descripcion, debeAceptar) => {
            const perfil = {
                ...PERFIL,
                anios_experiencia_reales: 1,
                perfil_profesional: 'Desarrollador web con un año de experiencia.',
            };
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({
                m: false, p: 0, r: 'experience', o: descripcion, c: ['anios_experiencia_reales', '1'],
            }));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { cita_perfil: 1 },
                        rechazos_contrato_por_regla: { cita_perfil_experiencia_no_excluyente: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });

        test('W1-F4 no contabiliza correctivo frenado por la guardia antes del HTTP', async () => {
            let llamadasReserva = 0;
            const guardia = {
                cerrada: false,
                cancelada: false,
                motivoCorte: null,
                signal: new AbortController().signal,
                tiempoAgotado: () => false,
                tieneMargenParaIntento: () => ({ permitir: true }),
                puedeReintentarDespuesDe: () => ({ permitir: true }),
                cerrar(motivo) {
                    this.cerrada = true;
                    this.motivoCorte = motivo;
                },
                reservarSolicitudHttp: () => {
                    llamadasReserva += 1;
                    if (llamadasReserva === 1) {
                        return {
                            signal: new AbortController().signal,
                            restanteMs: 5000,
                            registro: { modeloDivergente: false },
                            anotarResultadoContenido: () => {},
                            finalizarIntento: () => {},
                        };
                    }
                    guardia.cerrar('tiempo_agotado');
                    const err = new Error('Tiempo agotado antes del correctivo.');
                    err.codigo = 'LIMITE_TIEMPO';
                    err.noReintentar = true;
                    err.detenerLote = true;
                    throw err;
                },
            };
            fetchSimulado.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    model: 'deepseek-flash',
                    choices: [{ finish_reason: 'stop', message: { content: '{json_invalido' } }],
                    usage: { prompt_tokens: 100, completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 0 } },
                }),
            });
            const pendientes = [
                { ...OFERTA, id: 701 },
                { ...OFERTA, id: 702 },
            ];
            const lote = await servicio.evaluarOfertasPendientes(pendientes, null, { guardiaIa: guardia });
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(lote).toMatchObject({
                evaluadas: 0,
                aprobadas: 0,
                rechazadas: 0,
                errores: 1,
                metricas_lote: {
                    consultas_iniciales: 1,
                    intentos_http: 1,
                    reintentos_http: 0,
                    intentos_correctivos: 0,
                    cortes_reintento_por_causa: { LIMITE_TIEMPO: 1 },
                },
            });
        });

        test('W1-F5 excluye oferta_id y texto libre de ambos registros en RESPUESTA_INVALIDA', async () => {
            const ofertaCanario = {
                ...OFERTA,
                id: 987654321,
                titulo: 'CANARIO_TITULO_W1F5',
                descripcion: 'CANARIO_DESC_W1F5 TypeScript requerido.',
            };
            const spyLog = jest.spyOn(console, 'log').mockImplementation(() => {});
            try {
                fetchSimulado.mockResolvedValueOnce(http({}));
                const lote = await servicio.evaluarOfertasPendientes([ofertaCanario]);
                expect(lote.errores).toBe(1);
                const logProgreso = JSON.stringify(spyLog.mock.calls);
                const logError = JSON.stringify(console.error.mock.calls);
                for (const salida of [logProgreso, logError]) {
                    expect(salida).not.toContain('987654321');
                    expect(salida).not.toContain('CANARIO_TITULO_W1F5');
                    expect(salida).not.toContain('CANARIO_DESC_W1F5');
                }
                const eventoFallo = console.error.mock.calls.find(c => c[0] === '[Evaluación] Fallo técnico de IA')?.[1];
                expect(eventoFallo).toBeDefined();
                expect(eventoFallo).not.toHaveProperty('oferta_id');
                expect(eventoFallo.correlacion_id).toMatch(/^[a-f0-9]{16}$/);
                expect(eventoFallo.correlacion_lote).toBe(lote.metricas_lote.correlacion_lote);
            } finally {
                spyLog.mockRestore();
            }
        });
    });

    describe('Work Ronda 2 (PR #206) — 4 hallazgos (2 P1, 2 P2)', () => {
        test.each([
            ['W2-F1 EN We recommend at least 3 years', 'We recommend at least 3 years of professional experience.', 'experience', false],
            ['W2-F1 ES Recomendamos al menos 3 años', 'Recomendamos al menos 3 años de experiencia profesional.', 'experiencia', false],
            ['W2-F1 EN relative clause desirable', 'At least 3 years of professional experience, which our team says is desirable.', 'experience', false],
            ['W2-F1 ES relativa deseable', 'Al menos 3 años de experiencia profesional, que nuestro equipo considera deseable.', 'experiencia', false],
            ['W2-F1 EN concessive although not required', 'At least 3 years of professional experience, although it is not required.', 'experience', false],
            ['W2-F1 control EN is required + deseable independiente', 'At least 3 years of professional experience is required, and React Native knowledge is desirable.', 'experience', true],
            ['W2-F3 EN is a requirement', 'At least 3 years of professional experience is a requirement.', 'experience', true],
            ['W2-F3 EN is needed', 'At least 3 years of experience is needed.', 'experience', true],
            ['W2-F3 ES son necesarios', 'Al menos 3 años de experiencia son necesarios.', 'experiencia', true],
            ['W2-F3 control EN is not a requirement', 'At least 3 years of professional experience is not a requirement.', 'experience', false],
            ['W2-F3 control EN is not needed', 'At least 3 years of experience is not needed.', 'experience', false],
            ['W2-F3 control ES no son necesarios', 'Al menos 3 años de experiencia no son necesarios.', 'experiencia', false],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const perfil = {
                ...PERFIL,
                anios_experiencia_reales: 1,
                perfil_profesional: 'Desarrollador web con un año de experiencia.',
            };
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({
                m: false, p: 0, r, o: descripcion, c: ['anios_experiencia_reales', '1'],
            }));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { cita_perfil: 1 },
                        rechazos_contrato_por_regla: { cita_perfil_experiencia_no_excluyente: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });

        test.each([
            ['W2-F2 IT Support but also maintain applications', 'We need IT Support to repair computers but also maintain applications.', 'IT Support', false],
            ['W2-F2 IT Support, but also maintain applications', 'We need IT Support to repair computers, but also maintain applications.', 'IT Support', false],
            ['W2-F2 IT Support as well as maintain applications', 'We need IT Support to repair computers as well as maintain applications.', 'IT Support', false],
            ['W2-F2 control IT Support but not maintain applications', 'We need IT Support to repair computers but not maintain applications.', 'IT Support', true],
            ['W2-F2 control IT Support and also maintain applications', 'We need IT Support to repair computers and also maintain applications.', 'IT Support', false],
            ['W2-F2 control IT Support other team maintains applications', 'We need IT Support to repair computers. Duties for other teams: maintain applications.', 'IT Support', true],
            ['W2-F4 Junior Tester physical brake pads', 'We need a Junior Tester to inspect brake pads.', 'Junior Tester', true],
            ['W2-F4 Senior Tester physical parts', 'We need a Senior Tester to inspect parts.', 'Senior Tester', true],
            ['W2-F4 control Junior QA Analyst', 'We need a Junior QA Analyst to execute test plans.', 'QA Analyst', false],
            ['W2-F4 control Manual QA Tester', 'We need a Manual QA Tester to execute test plans.', 'QA Tester', false],
            ['W2-F4 control Junior Software Tester', 'We need a Junior Software Tester to execute test plans.', 'Software Tester', false],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o: descripcion, c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta]);
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });
    });

    describe('Work Ronda 3 (PR #206) — 3 hallazgos (1 P1, 2 P2)', () => {
        test.each([
            ['W3-F1 Manual Tester execute software test cases', 'We need a Manual Tester to execute software test cases.', 'Manual Tester', false],
            ['W3-F1 Junior Engineer implement backend APIs', 'We need a Junior Engineer to implement backend APIs.', 'Junior Engineer', false],
            ['W3-F1 ES tester manual ejecutar casos de prueba de software', 'Necesitamos un tester manual para ejecutar casos de prueba de software.', 'tester manual', false],
            ['W3-F1 ES ingeniero junior implementar apis backend', 'Necesitamos un ingeniero junior para implementar APIs backend.', 'ingeniero junior', false],
            ['W3-F1 control Junior Tester inspect brake pads', 'We need a Junior Tester to inspect brake pads.', 'Junior Tester', true],
            ['W3-F1 control Senior Engineer inspect turbines', 'We need a Senior Engineer to inspect turbines.', 'Senior Engineer', true],
            ['W3-F1 control Field Engineer maintain pipelines', 'We need a Field Engineer to maintain pipelines.', 'Field Engineer', true],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o: descripcion, c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta]);
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });

        test.each([
            ['W3-F2 EN concessive with own subject React is preferred', 'At least 3 years of professional experience is required, although React is preferred.', 'experience', true],
            ['W3-F2 ES concesiva con sujeto propio React es deseable', 'Al menos 3 años de experiencia profesional son obligatorios, aunque React es deseable.', 'experiencia', true],
            ['W3-F2 control EN concessive modifying minimum', 'At least 3 years of professional experience, although it is not required.', 'experience', false],
            ['W3-F2 control ES concesiva sobre el mínimo', 'Al menos 3 años de experiencia profesional, aunque no es obligatorio.', 'experiencia', false],
            ['W3-F2 control EN relative clause modifying minimum', 'At least 3 years of professional experience, which our team says is desirable.', 'experience', false],
            ['W3-F3 EN leading recommendation with own object', 'We recommend React, and at least 3 years of professional experience is required.', 'experience', true],
            ['W3-F3 ES recomendación previa con objeto propio', 'Recomendamos React y al menos 3 años de experiencia son obligatorios.', 'experiencia', true],
            ['W3-F3 control EN recommend applies to years', 'We recommend at least 3 years of professional experience.', 'experience', false],
            ['W3-F3 control ES recomendamos aplica a años', 'Recomendamos al menos 3 años de experiencia profesional.', 'experiencia', false],
            ['W3-F3 EN right-hand although we recommend React', 'At least 3 years of professional experience is required, although we recommend React.', 'experience', true],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const perfil = {
                ...PERFIL,
                anios_experiencia_reales: 1,
                perfil_profesional: 'Desarrollador web con un año de experiencia.',
            };
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({
                m: false, p: 0, r, o: descripcion, c: ['anios_experiencia_reales', '1'],
            }));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { cita_perfil: 1 },
                        rechazos_contrato_por_regla: { cita_perfil_experiencia_no_excluyente: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });
    });

    describe('Work Ronda 4 (PR #206) — 2 hallazgos + Codex inline 5115380367', () => {
        test.each([
            ['W4-F1 EN shared recommend without own obligation', 'We recommend React and at least 3 years of professional experience.', 'experience', false],
            ['W4-F1 ES recomendación compartida sin obligación propia', 'Recomendamos React y al menos 3 años de experiencia profesional.', 'experiencia', false],
            ['W4-F1 EN shared prefer without own obligation', 'We prefer React and at least 3 years of professional experience.', 'experience', false],
            ['W4-F1 control EN recommend + own is required', 'We recommend React, and at least 3 years of professional experience is required.', 'experience', true],
            ['W4-F1 control ES recomendamos + son obligatorios', 'Recomendamos React y al menos 3 años de experiencia son obligatorios.', 'experiencia', true],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const perfil = {
                ...PERFIL,
                anios_experiencia_reales: 1,
                perfil_profesional: 'Desarrollador web con un año de experiencia.',
            };
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({
                m: false, p: 0, r, o: descripcion, c: ['anios_experiencia_reales', '1'],
            }));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { cita_perfil: 1 },
                        rechazos_contrato_por_regla: { cita_perfil_experiencia_no_excluyente: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });

        test.each([
            ['W4-F2 Junior Tester manual tests on brake pads', 'We need a Junior Tester to run manual tests on brake pads.', 'Junior Tester', true],
            ['W4-F2 control Junior Tester software tests on web application', 'We need a Junior Tester to run software tests on a web application.', 'Junior Tester', false],
            ['W4-F2 control Junior Tester manual software tests', 'We need a Junior Tester to run manual software tests.', 'Junior Tester', false],
            ['W4-F2 control Junior Tester manual tests on a web app', 'We need a Junior Tester to run manual tests on a web app.', 'Junior Tester', false],
            ['W4-F2 control Junior Tester inspect brake pads', 'We need a Junior Tester to inspect brake pads.', 'Junior Tester', true],
            ['Codex 5115380367 Quality Assurance industrial', 'Buscamos Quality Assurance industrial para inspeccionar piezas de fábrica.', 'Quality Assurance industrial', true],
            ['Codex 5115380367 control Quality Assurance Analyst', 'We need a Quality Assurance Analyst to execute test plans.', 'Quality Assurance Analyst', false],
        ])('%s', async (_caso, descripcion, r, debeAceptar) => {
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({ m: false, p: 0, r, o: descripcion, c: null }));
            const lote = await servicio.evaluarOfertasPendientes([oferta]);
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { alcance_semantica: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });
    });

    describe('Work Ronda 5 (PR #206) — 1 hallazgo P2 + Codex inline 5115466009', () => {
        test.each([
            ['W5-F1 EN It is required to have at least 3 years in React + desirable', 'It is required to have at least 3 years of professional experience in React, and database skills are preferred.', 'experience', 1, true, null],
            ['W5-F1 ES Es obligatorio contar con al menos 3 años en React + se valora', 'Es obligatorio contar con al menos 3 años de experiencia profesional en React y se valora el conocimiento de bases de datos.', 'experiencia', 1, true, null],
            ['W5-F1 control W4-F1 shared recommend without obligation', 'We recommend React and at least 3 years of professional experience.', 'experience', 1, false, 'cita_perfil_experiencia_no_excluyente'],
            ['W5-F1 control W1-F3 compound prepositional without obligation', 'At least 3 years of experience in React Native and Node.js is preferred.', 'experience', 1, false, 'cita_perfil_experiencia_no_excluyente'],
            ['Codex 5115466009 ES rango con raya 2–5 años (3 dentro del rango)', '2–5 años de experiencia excluyentes.', 'experiencia', 3, false, 'cita_perfil_experiencia_invalida'],
            ['Codex 5115466009 ES rango textual 2 a 5 años (3 dentro del rango)', '2 a 5 años de experiencia excluyentes.', 'experiencia', 3, false, 'cita_perfil_experiencia_invalida'],
            ['Codex 5115466009 EN range 2 to 5 years (3 inside range)', '2 to 5 years of professional experience is required.', 'experience', 3, false, 'cita_perfil_experiencia_invalida'],
            ['Codex 5115466009 control Node 20 y 5 años obligatorios (3 < 5)', 'Node 20 y 5 años de experiencia excluyentes.', 'experiencia', 3, true, null],
        ])('%s', async (_caso, descripcion, r, anios, debeAceptar, reglaEsperada) => {
            const perfil = {
                ...PERFIL,
                anios_experiencia_reales: anios,
                perfil_profesional: `Desarrollador web con ${anios} año(s) de experiencia.`,
            };
            const oferta = { ...OFERTA, descripcion };
            fetchSimulado.mockResolvedValueOnce(http({
                m: false, p: 0, r, o: descripcion, c: ['anios_experiencia_reales', String(anios)],
            }));
            const lote = await servicio.evaluarOfertasPendientes([oferta], null, { preferenciasFijadas: perfil });
            if (debeAceptar) {
                expect(lote).toMatchObject({ evaluadas: 1, aprobadas: 0, rechazadas: 1, errores: 0 });
                expect(cache.guardarCache).toHaveBeenCalledTimes(1);
            } else {
                expect(lote).toMatchObject({
                    evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
                    metricas_lote: {
                        fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                        rechazos_contrato_por_categoria: { cita_perfil: 1 },
                        rechazos_contrato_por_regla: { [reglaEsperada]: 1 },
                    },
                });
                expect(cache.guardarCache).not.toHaveBeenCalled();
            }
        });
    });
});
