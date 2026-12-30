jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({
    ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn(),
}));

const { consultarDeepSeek } = require('../../src/config/deepseek');
const { evaluarOferta } = require('../../src/servicios/servicio-evaluacion');
const { extraerRequisitosAdicionales } = require('../../src/servicios/evaluacion/entradas-evaluacion');
const scraping = require('../../src/servicios/servicio-scraping');
const { normalizarLote } = require('../../src/servicios/servicio-normalizacion');

const fetchOriginal = global.fetch;
const ingles = 'We are looking for a junior engineer to join our team. You will work with our customers and you should have experience with the tools.';
const mixto = 'Buscamos una persona para nuestro equipo. Responsibilities: maintain our product. Nice to have: React.';
const remoto = (id, description = ingles, date) => ({
    id, position: `Oferta sintética ${id}`, description, date, url: `https://remoteok.com/remote-jobs/sintetico-${id}`,
});
const respuesta = cuerpo => ({ ok: true, json: async () => cuerpo });

beforeEach(() => { global.fetch = jest.fn(); });
afterEach(() => { global.fetch = fetchOriginal; jest.useRealTimers(); jest.restoreAllMocks(); });

test.each([
    ['sin cabecera', []],
    ['con cabecera técnica', [{ legal: 'Aviso de uso sintético', last_updated: 123 }]],
])('RemoteOK %s conserva la primera oferta y mide las mismas filas que normaliza', async (_caso, cabecera) => {
    const hoy = new Date().toISOString();
    const primera = { ...remoto(1, ingles, hoy), legal: 'Condiciones de esta oferta' };
    const segunda = remoto(2, mixto);
    const antigua = remoto(3, mixto, new Date(Date.now() - 31 * 86400000).toISOString());
    global.fetch.mockResolvedValueOnce(respuesta([...cabecera, primera, antigua, segunda, primera, remoto(4)]))
        .mockResolvedValueOnce(respuesta([segunda, remoto(5), remoto(6)]));

    const ofertas = await scraping.ejecutarScrapingRemoteOK({ terminos: ['frontend', 'qa'], maxResultados: 3 });

    expect(ofertas.map(o => [o.datos_crudos.id, o.descripcion])).toEqual([[1, ingles], [2, mixto], [5, ingles]]);
    expect(ofertas[1].fecha_publicacion).toBeNull();
    expect(ofertas.metricas).toMatchObject({ estado: 'completada', motivoFinalizacion: 'limite_resultados', ventanaDias: 30,
        maxResultados: 3, totalCrudos: 8, totalElegibles: 3, duplicadasDescartadas: 2,
        antiguasDescartadas: 1, sinFechaConocida: 4, idiomaDescartadas: 0, peticionesRealizadas: 2, errores: [] });
    expect(ofertas.resultadosConsultas).toEqual([
        { consulta: 'frontend', estado: 'completada', totalCrudos: 5, totalElegibles: 2, peticionesRealizadas: 1, errores: [] },
        { consulta: 'qa', estado: 'completada', totalCrudos: 3, totalElegibles: 1, peticionesRealizadas: 1, errores: [] },
    ]);
    expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?tags=frontend', '?tags=qa']);
});

test('RemoteOK no confunde una fila incompleta ni un aviso con URL con la cabecera legal', async () => {
    const valida = { ...remoto(1, mixto), legal: true };
    global.fetch.mockResolvedValue(respuesta([{ legal: true }, { position: 'Sin URL', legal: true }, valida]));
    const ofertas = await scraping.ejecutarScrapingRemoteOK({ terminos: ['qa'] });
    expect(ofertas.map(o => o.url)).toEqual([valida.url]);
    const errores = [{ tipo: 'respuesta_invalida', consulta: 'qa', mensaje: 'No pude normalizar todas las filas recibidas del proveedor.' }];
    expect(ofertas.metricas).toMatchObject({ estado: 'parcial', totalCrudos: 2, totalElegibles: 1, peticionesRealizadas: 1, errores });
    expect(ofertas.resultadosConsultas).toEqual([
        { consulta: 'qa', estado: 'parcial', totalCrudos: 2, totalElegibles: 1, peticionesRealizadas: 1, errores },
    ]);
    expect(global.fetch).toHaveBeenCalledTimes(1);
});

test.each([
    ['cuerpo sin lista de avisos', { 'job-count': 0, legal: 'Aviso sintético' }, 'error', 0, [], 'Recibí una respuesta inválida del proveedor.'],
    ['lista vacía', { 'job-count': 0, jobs: [] }, 'sin_resultados', 0, [], null],
    ['lista con fila inválida', { 'job-count': 20, legal: 'Aviso sintético', jobs: [{ title: 'Sin URL' }] }, 'error', 1, [], 'No pude normalizar todas las filas recibidas del proveedor.'],
    ['lista con fila inválida y oferta útil', { 'job-count': 20, jobs: [{ title: 'Sin URL' }, {
        id: 12, url: 'https://remotive.com/remote-jobs/sintetico-12', title: 'QA', description: mixto,
    }] }, 'parcial', 2, [12], 'No pude normalizar todas las filas recibidas del proveedor.'],
])('Remotive distingue %s', async (_caso, cuerpo, estado, crudas, ids, mensaje) => {
    global.fetch.mockResolvedValue(respuesta(cuerpo));
    const ofertas = await scraping.ejecutarScrapingRemotive({ terminos: ['qa'], maxResultados: 7 });
    const errores = mensaje ? [{ tipo: 'respuesta_invalida', consulta: 'qa', mensaje }] : [];
    expect(ofertas.map(o => o.datos_crudos.id)).toEqual(ids);
    expect(ofertas.metricas).toMatchObject({ estado, totalCrudos: crudas, totalElegibles: ids.length,
        peticionesRealizadas: 1, idiomaDescartadas: 0, errores });
    expect(ofertas.resultadosConsultas).toEqual([
        { consulta: 'qa', estado, totalCrudos: crudas, totalElegibles: !crudas && mensaje ? null : ids.length, peticionesRealizadas: 1, errores },
    ]);
    expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?category=qa&limit=7']);
});

const espanol = 'Buscamos una persona para nuestro equipo. Vas a colaborar con clientes y realizar pruebas de aplicaciones.';

describe.each([
    ['RemoteOK', scraping.ejecutarScrapingRemoteOK, remoto, filas => filas, 'company', 'location'],
    ['Remotive', scraping.ejecutarScrapingRemotive, (id, description, publication_date) => ({
        id, title: `Oferta sintética ${id}`, description, publication_date, url: `https://remotive.com/remote-jobs/sintetico-${id}`,
    }), filas => ({ jobs: filas }), 'company_name', 'candidate_required_location'],
])('%s: formatos de empresa y ubicación', (_fuente, ejecutar, aviso, cuerpo, empresa, ubicacion) => {
    const errores = [{ tipo: 'respuesta_invalida', consulta: 'qa', mensaje: 'No pude normalizar todas las filas recibidas del proveedor.' }];

    test.each([
        ['empresa', { name: 'ACME' }, ingles],
        ['ubicacion', ['Worldwide'], espanol],
    ])('un duplicado con %s no textual conserva el lote y deja aviso en la consulta', async (campo, valor, descripcion) => {
        const campoCrudo = campo === 'empresa' ? empresa : ubicacion;
        const primerAviso = aviso(1, descripcion);
        const ultimoAviso = { ...aviso(4, espanol), [empresa]: 'ACME válida', [ubicacion]: 'Worldwide' };
        global.fetch.mockResolvedValueOnce(respuesta(cuerpo([primerAviso, { ...primerAviso, [campoCrudo]: valor }, ultimoAviso])));

        const ofertas = await ejecutar({ terminos: ['qa'], maxResultados: 3 });

        expect({
            ofertas: ofertas.map(o => [o.datos_crudos.id, o.descripcion, o.empresa, o.ubicacion]),
            consultas: ofertas.resultadosConsultas,
        }).toEqual({
            ofertas: [[1, descripcion, null, null], [4, espanol, 'ACME válida', 'Worldwide']],
            consultas: [{ consulta: 'qa', estado: 'parcial', totalCrudos: 3, totalElegibles: 2, peticionesRealizadas: 1, errores }],
        });
        expect(ofertas[0].datos_crudos[campoCrudo]).toEqual(valor);
        expect(ofertas[0].identidad_canonica).not.toBe(ofertas[1].identidad_canonica);
        expect(ofertas.metricas).toMatchObject({ estado: 'parcial', motivoFinalizacion: 'respuesta_invalida',
            totalCrudos: 3, totalElegibles: 2, duplicadasDescartadas: 1, idiomaDescartadas: 0, peticionesRealizadas: 1, errores });
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    test('sin filas elegibles, el formato inválido no se presenta como un resultado vacío válido', async () => {
        const antigua = new Date(Date.now() - 31 * 86400000).toISOString();
        global.fetch.mockResolvedValueOnce(respuesta(cuerpo([{ ...aviso(1, espanol, antigua), [ubicacion]: ['Worldwide'] }])));

        const ofertas = await ejecutar({ terminos: ['qa'] });

        expect(ofertas).toEqual([]);
        expect(ofertas.metricas).toMatchObject({ estado: 'error', motivoFinalizacion: 'respuesta_invalida',
            totalCrudos: 1, totalElegibles: 0, antiguasDescartadas: 1, peticionesRealizadas: 1, errores });
        expect(ofertas.resultadosConsultas).toEqual([
            { consulta: 'qa', estado: 'error', totalCrudos: 1, totalElegibles: 0, peticionesRealizadas: 1, errores },
        ]);
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    test('los detalles textuales de un duplicado completan la oferta sin generar un error', async () => {
        const original = { ...aviso(1, espanol), [empresa]: '', [ubicacion]: null };
        global.fetch.mockResolvedValueOnce(respuesta(cuerpo([original, { ...original, [empresa]: 'ACME', [ubicacion]: 'Worldwide' }])));

        const ofertas = await ejecutar({ terminos: ['qa'], maxResultados: 2 });

        expect(ofertas).toMatchObject([{ url: original.url, descripcion: espanol, empresa: 'ACME', ubicacion: 'Worldwide' }]);
        expect(ofertas.metricas).toMatchObject({ estado: 'completada', totalCrudos: 2, totalElegibles: 1,
            duplicadasDescartadas: 1, peticionesRealizadas: 1, errores: [] });
        expect(ofertas.resultadosConsultas).toEqual([
            { consulta: 'qa', estado: 'completada', totalCrudos: 2, totalElegibles: 1, peticionesRealizadas: 1, errores: [] },
        ]);
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });
});

const inglesExcluyente = 'Inglés avanzado excluyente.';
const inglesOpcional = 'El inglés avanzado no es excluyente.';
const guardiasObligatorias = 'Guardias obligatorias.';
const guardiasOpcionales = 'Las guardias no son obligatorias.';
const residencia = 'Latin America';
const residenciaDistinta = 'United States only';

test.each([
    ['vacíos o malformados', [], [], ['Worldwide'], [inglesExcluyente], [guardiasObligatorias], [residencia], 2, true],
    ['con objeto no textual', [false, '   '], { texto: 'No es un requisito textual.' }, { observaciones_consolidadas: ['Worldwide', 'Canada'] },
        [inglesExcluyente], [guardiasObligatorias], [residencia], 2, true],
    ['válidos y contradictorios', inglesOpcional, [guardiasOpcionales], residenciaDistinta,
        [inglesExcluyente, inglesOpcional], [guardiasObligatorias, guardiasOpcionales], [residencia, residenciaDistinta], 1, false],
])('F2: Remotive conserva hasta el mensaje de evaluación ante duplicados %s', async (_caso, requirements, requisitos, ubicacion, ingles, guardias, residencias, maxResultados, invalida) => {
    const original = { id: 91, title: 'QA', url: 'https://remotive.com/remote-jobs/sintetico-91',
        description: mixto, requirements: [inglesExcluyente], requisitos: [guardiasObligatorias], candidate_required_location: residencia };
    global.fetch.mockResolvedValueOnce(respuesta({ jobs: [original, {
        ...original, requirements, requisitos, candidate_required_location: ubicacion,
    }] }));
    consultarDeepSeek.mockReset().mockResolvedValueOnce('{"m":null,"r":"aviso"}');

    const ofertas = await scraping.ejecutarScrapingRemotive({ terminos: ['qa'], maxResultados });
    expect(ofertas.map(o => [o.url, o.ubicacion, o.descripcion])).toEqual([[original.url, residencia, mixto]]);
    const resultado = await evaluarOferta(ofertas[0], null, null, {}, { forzar: true });
    expect(resultado).toMatchObject({ match: null, aviso_insuficiente: true });
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
    const mensaje = consultarDeepSeek.mock.lastCall[1];
    expect({ requirements: ofertas[0].datos_crudos.requirements, requisitos: ofertas[0].datos_crudos.requisitos,
        residencia: ofertas[0].datos_crudos.candidate_required_location,
        requisitosEnviados: mensaje.split('\n').filter(linea => /inglés avanzado|guardias/i.test(linea)),
        residenciasEnviadas: mensaje.split('\n').filter(linea => linea.startsWith('Residencia requerida (metadato de la fuente): ')),
    }).toEqual({ requirements: ingles, requisitos: guardias,
        residencia: residencias.length === 1 ? residencia : { observaciones_consolidadas: residencias },
        requisitosEnviados: [...ingles, ...guardias],
        residenciasEnviadas: residencias.map(literal => `Residencia requerida (metadato de la fuente): ${literal}`),
    });
    const estado = invalida ? 'parcial' : 'completada';
    const errores = invalida ? [{ tipo: 'respuesta_invalida', consulta: 'qa', mensaje: 'No pude normalizar todas las filas recibidas del proveedor.' }] : [];
    expect(ofertas.metricas).toMatchObject({ estado, totalCrudos: 2, totalElegibles: 1,
        duplicadasDescartadas: 1, peticionesRealizadas: 1, errores });
    expect(ofertas.resultadosConsultas).toEqual([
        { consulta: 'qa', estado, totalCrudos: 2, totalElegibles: 1, peticionesRealizadas: 1, errores },
    ]);
    expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual([`?category=qa&limit=${maxResultados}`]);
});

test('Remotive sin duplicados conserva residencia textual y requisitos escalares en la entrada de evaluación', async () => {
    const original = { id: 92, title: 'QA', url: 'https://remotive.com/remote-jobs/sintetico-92',
        description: mixto, requirements: inglesExcluyente, candidate_required_location: residencia };
    global.fetch.mockResolvedValueOnce(respuesta({ jobs: [original] }));
    consultarDeepSeek.mockReset().mockResolvedValueOnce('{"m":null,"r":"aviso"}');
    const [oferta] = await scraping.ejecutarScrapingRemotive({ terminos: ['qa'] });
    expect(oferta.datos_crudos).toMatchObject(original);
    await evaluarOferta(oferta, null, null, {}, { forzar: true });
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(consultarDeepSeek.mock.lastCall[1]).toContain(`Residencia requerida (metadato de la fuente): ${residencia}\n`);
    expect(consultarDeepSeek.mock.lastCall[1]).toContain(`\n${inglesExcluyente}\n`);
});

test.each([
    [['frontend', 'qa'], 'limite_resultados', 1],
    [['frontend'], 'agotado', 0],
])('F3: RemoteOK retira la identidad antigua sin agregar peticiones para los tags %j', async (terminos, motivoFinalizacion, consultasOmitidas) => {
    jest.useFakeTimers({ now: new Date('2026-12-30T00:00:00Z') });
    const antigua = '2026-11-29T00:00:00Z';
    global.fetch.mockResolvedValueOnce(respuesta([remoto(1), remoto(1, mixto, antigua)]));

    const ofertas = await scraping.ejecutarScrapingRemoteOK({ terminos, maxResultados: 1 });

    expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?tags=frontend']);
    expect({ ofertas: ofertas.map(o => o.datos_crudos.id), metricas: ofertas.metricas,
        consultas: ofertas.resultadosConsultas }).toEqual({ ofertas: [], metricas: expect.objectContaining({
        estado: 'sin_resultados', motivoFinalizacion, totalCrudos: 2, totalElegibles: 0, duplicadasDescartadas: 1,
        antiguasDescartadas: 1, sinFechaConocida: 0, peticionesRealizadas: 1, consultasOmitidas, errores: [],
    }), consultas: [{ consulta: 'frontend', estado: 'sin_resultados', totalCrudos: 2, totalElegibles: 0, peticionesRealizadas: 1, errores: [] }] });
});

test('F3: RemoteOK conserva la fila reciente tras una antigua del mismo tag en el orden de las elegibles', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-30T00:00:00Z') });
    const antigua = '2026-11-29T00:00:00Z';
    const reciente = '2026-12-29T00:00:00Z';
    global.fetch.mockResolvedValueOnce(respuesta([remoto(1, ingles, antigua), remoto(2), remoto(1, mixto, reciente)]));

    const ofertas = await scraping.ejecutarScrapingRemoteOK({ terminos: ['frontend'], maxResultados: 2 });

    expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?tags=frontend']);
    expect(ofertas.map(o => [o.datos_crudos.id, o.fecha_publicacion, o.datos_crudos.date, o.descripcion])).toEqual([
        [2, null, undefined, ingles], [1, new Date(reciente), reciente, mixto],
    ]);
    expect(ofertas.metricas).toMatchObject({ estado: 'completada', motivoFinalizacion: 'limite_resultados', totalCrudos: 3,
        totalElegibles: 2, duplicadasDescartadas: 1, antiguasDescartadas: 0, sinFechaConocida: 1, peticionesRealizadas: 1, errores: [] });
    expect(ofertas.resultadosConsultas).toEqual([
        { consulta: 'frontend', estado: 'completada', totalCrudos: 3, totalElegibles: 2, peticionesRealizadas: 1, errores: [] },
    ]);
});

test('F3: RemoteOK atribuye la recuperación de una fecha antigua al tag de la observación reciente, no a una sin fecha', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-30T00:00:00Z') });
    const antigua = '2026-11-29T00:00:00Z';
    const reciente = '2026-12-29T00:00:00Z';
    const recuperada = { ...remoto(1, mixto, reciente), url: 'https://remoteok.com/remote-jobs/sintetico-1-corregido' };
    global.fetch.mockResolvedValueOnce(respuesta([remoto(1, ingles, antigua), remoto(2, ingles, antigua), remoto(3)]))
        .mockResolvedValueOnce(respuesta([remoto(4, mixto, reciente), recuperada, remoto(2), remoto(3, ingles, antigua)]));

    const ofertas = await scraping.ejecutarScrapingRemoteOK({ terminos: ['frontend', 'qa', 'node'], maxResultados: 2 });

    expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?tags=frontend', '?tags=qa']);
    expect({ ofertas: ofertas.map(o => [o.url, o.fecha_publicacion]), metricas: ofertas.metricas,
        consultas: ofertas.resultadosConsultas }).toEqual({ ofertas: [[remoto(4).url, new Date(reciente)], [recuperada.url, new Date(reciente)]],
        metricas: expect.objectContaining({ estado: 'completada', motivoFinalizacion: 'limite_resultados', totalCrudos: 7,
            totalElegibles: 2, duplicadasDescartadas: 3, antiguasDescartadas: 2, sinFechaConocida: 0,
            peticionesRealizadas: 2, consultasOmitidas: 1, errores: [],
        }), consultas: [
            { consulta: 'frontend', estado: 'sin_resultados', totalCrudos: 3, totalElegibles: 0, peticionesRealizadas: 1, errores: [] },
            { consulta: 'qa', estado: 'completada', totalCrudos: 4, totalElegibles: 2, peticionesRealizadas: 1, errores: [] },
        ],
    });
});

test.each([
    ['antigua → sin fecha → reciente', [0, 1, 2], false],
    ['sin fecha → antigua → reciente', [1, 0, 2], false],
    ['antigua con otros requisitos → sin fecha → reciente', [0, 1, 2], true],
    ['reciente con evidencia → antigua con otros requisitos', [1, 0], true],
])('F3: RemoteOK conserva la evidencia que no proviene de avisos vencidos (%s)', async (_caso, orden, conTextoAntiguo) => {
    jest.useFakeTimers({ now: new Date('2026-12-30T00:00:00Z') });
    const antigua = '2026-11-29T00:00:00Z';
    const reciente = '2026-12-29T00:00:00Z';
    const descripcion = 'QA con Selenium obligatorio';
    const requisito = 'SQL requerido';
    const textoAntiguo = 'La vacante anterior tenía responsabilidades distintas y requería conocimientos avanzados en COBOL.';
    const soloReciente = orden.length === 2;
    const antiguaCruda = remoto(1, conTextoAntiguo ? textoAntiguo : null, antigua);
    if (conTextoAntiguo) antiguaCruda.requirements = soloReciente ? [] : ['COBOL requerido'];
    const filas = [antiguaCruda,
        { ...remoto(1, descripcion, soloReciente ? reciente : undefined), requirements: [requisito] },
        { ...remoto(1, null, reciente), ...(conTextoAntiguo ? { requirements: [] } : {}) },
    ];
    global.fetch.mockResolvedValueOnce(respuesta(orden.map(indice => filas[indice])));

    const ofertas = await scraping.ejecutarScrapingRemoteOK({ terminos: ['frontend'], maxResultados: 2 });

    expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?tags=frontend']);
    expect(ofertas.metricas).toMatchObject({ estado: 'completada', motivoFinalizacion: 'agotado', totalCrudos: orden.length,
        totalElegibles: 1, duplicadasDescartadas: orden.length - 1, antiguasDescartadas: 0, sinFechaConocida: 0,
        peticionesRealizadas: 1, consultasOmitidas: 0, errores: [] });
    expect(ofertas.resultadosConsultas).toEqual([
        { consulta: 'frontend', estado: 'completada', totalCrudos: orden.length, totalElegibles: 1, peticionesRealizadas: 1, errores: [] },
    ]);
    expect(ofertas.map(o => [o.fecha_publicacion, o.datos_crudos.date, o.descripcion, o.datos_crudos.description,
        o.datos_crudos.requirements, extraerRequisitosAdicionales(o)]))
        .toEqual([[new Date(reciente), reciente, descripcion, descripcion, [requisito], requisito]]);
    expect(JSON.stringify(ofertas)).not.toContain('COBOL');
});

test('F3: RemoteOK aplica la ventana entre tags antes del reparto definitivo y conserva borde, reciente y sin fecha', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-30T00:00:00Z') });
    const antigua = '2026-11-29T00:00:00Z';
    const borde = '2026-11-30T00:00:00Z';
    const reciente = '2026-12-29T00:00:00Z';
    global.fetch.mockResolvedValueOnce(respuesta([remoto(1), remoto(2, mixto, borde), remoto(3), remoto(5)]))
        .mockResolvedValueOnce(respuesta([remoto(1, mixto, antigua), remoto(4, mixto, reciente), remoto(5, mixto, reciente)]));

    const ofertas = await scraping.ejecutarScrapingRemoteOK({ terminos: ['frontend', 'qa'], maxResultados: 4 });

    expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?tags=frontend', '?tags=qa']);
    expect({ ofertas: ofertas.map(o => [o.datos_crudos.id, o.fecha_publicacion]), metricas: ofertas.metricas,
        consultas: ofertas.resultadosConsultas }).toEqual({ ofertas: [[2, new Date(borde)], [3, null], [4, new Date(reciente)], [5, new Date(reciente)]],
        metricas: expect.objectContaining({ estado: 'completada', motivoFinalizacion: 'limite_resultados', totalCrudos: 7,
            totalElegibles: 4, duplicadasDescartadas: 2, antiguasDescartadas: 1, sinFechaConocida: 1,
            peticionesRealizadas: 2, consultasOmitidas: 0, errores: [],
        }), consultas: [
            { consulta: 'frontend', estado: 'completada', totalCrudos: 4, totalElegibles: 3, peticionesRealizadas: 1, errores: [] },
            { consulta: 'qa', estado: 'completada', totalCrudos: 3, totalElegibles: 1, peticionesRealizadas: 1, errores: [] },
        ],
    });
});

const corte = '2026-11-30T00:00:00.000Z';
const antesDelCorte = '2026-11-29T23:59:59.999Z';
const descripcionSQL = 'QA con SQL obligatorio.';
const requisitosSQL = { requirements: ['SQL requerido.'], requisitos: ['Pruebas funcionales.'] };

const filasFecha = {
    v: ['Aviso vencido con una descripción más larga que exige experiencia avanzada en COBOL.', antesDelCorte,
        { requirements: ['COBOL excluyente.'], requisitos: ['COBOL avanzado.'], candidate_required_location: residenciaDistinta }],
    s: [descripcionSQL, undefined, { ...requisitosSQL, candidate_required_location: residencia }],
    b: [null, corte, { requirements: [], requisitos: { texto: 'No es un requisito textual.' } }],
};

describe.each([
    ['Remotive', scraping.ejecutarScrapingRemotive, (id, description, publication_date) => ({
        id, title: 'QA', description, publication_date, url: `https://remotive.com/remote-jobs/sintetico-${id}`,
    }), filas => ({ jobs: filas }), 'publication_date', 'customer-service', max => `?category=qa&limit=${max}`],
    ['RemoteOK', scraping.ejecutarScrapingRemoteOK, (id, descripcion, fecha) => ({
        ...remoto(id, descripcion, fecha), epoch: fecha ? Date.parse(fecha) / 1000 : null,
    }), filas => filas, 'date', 'support', () => '?tags=qa'],
])('%s comparte la matriz de fecha y evidencia', (_fuente, ejecutar, aviso, cuerpo, campoFecha, consultaSoporte, queryQA) => {
    const filas = orden => [...orden].map(tipo => {
        const [descripcion, fecha, evidencia] = filasFecha[tipo];
        return { ...aviso(1, descripcion, fecha), ...evidencia };
    });
    const efectivaSQL = [{ fecha_publicacion: new Date(corte), descripcion: descripcionSQL, datos_crudos: {
        id: 1, [campoFecha]: corte, ...(campoFecha === 'date' ? { epoch: Date.parse(corte) / 1000 } : {}),
        description: descripcionSQL, ...requisitosSQL, candidate_required_location: residencia,
    } }];

    beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-30T00:00:00.000Z') }));

    test.each(['vs', 'sv', 'vsb', 'vbs', 'svb', 'sbv', 'bvs', 'bsv', 'bs', 'sb'])('cupo 1, orden %s: sólo evidencia no vencida y borde inclusive', async orden => {
        global.fetch.mockResolvedValueOnce(respuesta(cuerpo(filas(orden))));
        const ofertas = await ejecutar({ terminos: ['qa', 'support'], maxResultados: 1 });
        const vigente = orden.includes('b');
        const estado = vigente ? 'completada' : 'sin_resultados';
        expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual([queryQA(1)]);
        expect(ofertas).toMatchObject(vigente ? efectivaSQL : []);
        expect(JSON.stringify(ofertas)).not.toMatch(/COBOL|United States only/);
        expect(ofertas.metricas).toMatchObject({ estado, motivoFinalizacion: 'limite_resultados', totalCrudos: orden.length,
            totalElegibles: Number(vigente), duplicadasDescartadas: orden.length - 1, antiguasDescartadas: Number(!vigente),
            sinFechaConocida: 0, peticionesRealizadas: 1, consultasOmitidas: 1, errores: [] });
        expect(ofertas.resultadosConsultas).toEqual([{
            consulta: 'qa', estado, totalCrudos: orden.length, totalElegibles: Number(vigente), peticionesRealizadas: 1, errores: [],
        }]);
    });

    test('si cae la primera identidad con cupo lleno, usa sólo la alternativa ya recibida', async () => {
        global.fetch.mockResolvedValueOnce(respuesta(cuerpo([...filas('sv'), aviso(2, mixto)])));
        const ofertas = await ejecutar({ terminos: ['qa', 'support'], maxResultados: 1 });
        expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual([queryQA(1)]);
        expect(ofertas.map(o => [o.datos_crudos.id, o.fecha_publicacion, o.descripcion])).toEqual([[2, null, mixto]]);
        expect(ofertas.metricas).toMatchObject({ estado: 'completada', motivoFinalizacion: 'limite_resultados', totalCrudos: 3,
            totalElegibles: 1, duplicadasDescartadas: 1, antiguasDescartadas: 1, sinFechaConocida: 1,
            peticionesRealizadas: 1, consultasOmitidas: 1, errores: [] });
        expect(ofertas.resultadosConsultas).toEqual([{
            consulta: 'qa', estado: 'completada', totalCrudos: 3, totalElegibles: 1, peticionesRealizadas: 1, errores: [],
        }]);
    });

    test('recupera en la consulta que confirma vigencia, sin confundir una identidad contigua', async () => {
        global.fetch.mockResolvedValueOnce(respuesta(cuerpo(filas('vs'))))
            .mockResolvedValueOnce(respuesta(cuerpo([...filas('b'), aviso(2, mixto)])));
        const ofertas = await ejecutar({ terminos: ['qa', 'support'], maxResultados: 2 });
        expect(global.fetch.mock.calls.map(([url]) => new URL(url).search))
            .toEqual([queryQA(2), campoFecha === 'date' ? '?tags=support' : '?category=customer-service&limit=2']);
        expect(ofertas).toMatchObject([...efectivaSQL, { fecha_publicacion: null, descripcion: mixto, datos_crudos: { id: 2 } }]);
        expect(JSON.stringify(ofertas)).not.toMatch(/COBOL|United States only/);
        expect(ofertas.metricas).toMatchObject({ estado: 'completada', motivoFinalizacion: 'limite_resultados', totalCrudos: 4,
            totalElegibles: 2, duplicadasDescartadas: 2, antiguasDescartadas: 0, sinFechaConocida: 1,
            peticionesRealizadas: 2, consultasOmitidas: 0, errores: [] });
        expect(ofertas.resultadosConsultas).toEqual([
            { consulta: 'qa', estado: 'sin_resultados', totalCrudos: 2, totalElegibles: 0, peticionesRealizadas: 1, errores: [] },
            { consulta: consultaSoporte, estado: 'completada', totalCrudos: 2, totalElegibles: 2, peticionesRealizadas: 1, errores: [] },
        ]);
    });
});

test.each([
    ['vacíos', [], '  ', false, [inglesExcluyente], [guardiasObligatorias]],
    ['malformados', { texto: 'No enviar este objeto.' }, [false, ['No enviar esta lista.']], false, [inglesExcluyente], [guardiasObligatorias]],
    ['malformados antes de literales', [null, ['No enviar esta lista.']], true, true, [inglesExcluyente], [guardiasObligatorias]],
    ['contradicciones textuales', [inglesOpcional, inglesOpcional, false], guardiasOpcionales, false,
        [inglesExcluyente, inglesOpcional], [guardiasObligatorias, guardiasOpcionales]],
])('RemoteOK conserva requirements y requisitos hasta el mensaje compacto con duplicados %s', async (_caso, requirements, requisitos, invertir, ingles, guardias) => {
    jest.useFakeTimers({ now: new Date('2026-12-30T00:00:00.000Z') });
    const original = { ...remoto(1, mixto, corte), requirements: [inglesExcluyente], requisitos: [guardiasObligatorias] };
    const duplicado = { ...original, requirements, requisitos };
    global.fetch.mockResolvedValueOnce(respuesta(invertir ? [duplicado, original] : [original, duplicado]));
    consultarDeepSeek.mockReset().mockResolvedValueOnce('{"m":null,"r":"aviso"}');

    const ofertas = await scraping.ejecutarScrapingRemoteOK({ terminos: ['qa'], maxResultados: 1 });
    await expect(evaluarOferta(ofertas[0], null, null, {}, { forzar: true })).resolves.toMatchObject({ match: null, aviso_insuficiente: true });
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
    const mensaje = consultarDeepSeek.mock.lastCall[1];
    expect(mensaje.split('\n').filter(linea => /inglés avanzado|guardias/i.test(linea))).toEqual([...ingles, ...guardias]);
    expect(mensaje).toContain('Requisitos adicionales provistos por la fuente');
    expect(mensaje).not.toMatch(/No enviar|\[object Object\]/);
    expect(ofertas.map(o => [o.url, o.fecha_publicacion, o.datos_crudos.requirements, o.datos_crudos.requisitos]))
        .toEqual([[original.url, new Date(corte), ingles, guardias]]);
    expect(ofertas.metricas).toMatchObject({ estado: 'completada', totalCrudos: 2, totalElegibles: 1,
        duplicadasDescartadas: 1, antiguasDescartadas: 0, sinFechaConocida: 0, peticionesRealizadas: 1, errores: [] });
    expect(ofertas.resultadosConsultas).toEqual([{
        consulta: 'qa', estado: 'completada', totalCrudos: 2, totalElegibles: 1, peticionesRealizadas: 1, errores: [],
    }]);
    expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?tags=qa']);
});

test.each([
    ['equivalentes', ['  United\tStates   only  ', 'United States only'], false],
    ['contradictorias', ['United States only', 'Worldwide'], true],
])('Remotive con residencias %s: el mensaje compacto y la validación distinguen evidencia escalar de observaciones', async (_caso, textos, conflicto) => {
    const ubicaciones = conflicto ? textos : ['United States only'];
    const original = { id: 1, title: 'QA', url: 'https://remotive.com/remote-jobs/sintetico-1', description: 'Pruebas funcionales.' };
    global.fetch.mockResolvedValueOnce(respuesta({ jobs: textos.map(candidate_required_location => ({ ...original, candidate_required_location })) }));
    consultarDeepSeek.mockReset().mockResolvedValueOnce(JSON.stringify({ m: false, p: 90, r: 'United States', o: 'United States only', c: null }));

    const ofertas = await scraping.ejecutarScrapingRemotive({ terminos: ['qa'], maxResultados: 1 });
    const [oferta] = ofertas;
    const resultado = await evaluarOferta(oferta, null, null, { perfil_profesional: 'Vivo en Buenos Aires, Argentina.' }, { forzar: true });
    expect(resultado).toMatchObject(conflicto
        ? { match: null, porcentaje: null, error: true, codigo_error: 'RESPUESTA_INVALIDA', firma_criterios_evaluacion: null }
        : { match: false, porcentaje: 90 });
    expect(oferta.datos_crudos.candidate_required_location).toEqual(conflicto ? { observaciones_consolidadas: ubicaciones } : ubicaciones[0]);
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
    const mensaje = consultarDeepSeek.mock.lastCall[1];
    expect(mensaje.includes('Observaciones de residencia de avisos duplicados (sin conciliar):')).toBe(conflicto);
    expect(mensaje.split('\n').filter(linea => linea.startsWith('Residencia requerida (metadato de la fuente): ')))
        .toEqual(ubicaciones.map(literal => `Residencia requerida (metadato de la fuente): ${literal}`));
    expect(ofertas.metricas).toMatchObject({ estado: 'completada', totalCrudos: 2, totalElegibles: 1,
        duplicadasDescartadas: 1, peticionesRealizadas: 1, errores: [] });
    expect(ofertas.resultadosConsultas).toEqual([{
        consulta: 'qa', estado: 'completada', totalCrudos: 2, totalElegibles: 1, peticionesRealizadas: 1, errores: [],
    }]);
    expect(global.fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?category=qa&limit=1']);
});

test('Adzuna conserva el extracto de origen y distingue ausencia sin pedir detalles', async () => {
    jest.useFakeTimers();
    jest.replaceProperty(process, 'env', { ADZUNA_APP_ID: 'sintetico', ADZUNA_APP_KEY: 'sintetico' });
    const extracto = '  Remote work. Build accessible applications with React. …  ';
    const cruda = (id, description) => ({ id, title: 'QA fully remote', description, redirect_url: `https://adzuna.test/${id}` });
    global.fetch.mockResolvedValue(respuesta({ results: [cruda(1, extracto), cruda(2)] }));
    const pendiente = scraping.ejecutarScrapingAdzuna({ terminos: ['qa'], maxResultados: 2 });
    await jest.advanceTimersByTimeAsync(2500);
    const ofertas = await pendiente;
    expect(ofertas).toMatchObject([
        { descripcion: extracto, descripcion_completitud: 'parcial', datos_crudos: { description: extracto } },
        { descripcion: null, descripcion_completitud: 'ausente' },
    ]);
    expect(ofertas.metricas).toMatchObject({ estado: 'completada', totalCrudos: 2, totalElegibles: 2, peticionesRealizadas: 1, errores: [] });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(new URL(global.fetch.mock.calls[0][0]).pathname).toMatch(/\/es\/search\/1$/);
});

test.each([
    ['texto directo', 'Pruebas funcionales.', 'Pruebas funcionales.'],
    ['texto estructurado', { text: 'Pruebas funcionales.', html: '<p>Otra representación</p>' }, 'Pruebas funcionales.'],
    ['sólo HTML sintético (límite observado)', { html: '<p>Pruebas funcionales.</p>' }, null],
])('Indeed mantiene #192: %s', (_caso, description, descripcion) => {
    const url = 'https://ar.indeed.com/viewjob?jk=abcdef0123456789';
    expect(normalizarLote([{ url, title: 'QA', description }], 'indeed')).toMatchObject([
        { url, plataforma: 'indeed', descripcion, datos_crudos: { description } },
    ]);
});
