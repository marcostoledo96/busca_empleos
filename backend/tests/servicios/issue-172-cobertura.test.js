jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));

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
