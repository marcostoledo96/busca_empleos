jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('apify-client', () => ({ ApifyClient: jest.fn(() => ({
    actor: jest.fn(), run: jest.fn(), dataset: jest.fn(),
})) }));

const { createServer } = require('node:http');
const { clienteApify } = require('../../src/config/apify');
const { ejecutarScrapingBumeran } = require('../../src/servicios/servicio-scraping');
const { resolverConfiguracion } = require('../../src/servicios/servicio-configuracion-busqueda');
const { normalizarOfertaBumeran } = require('../../src/servicios/servicio-normalizacion');

const oferta = {
    id: 91001, title: 'Analista de pruebas', company: 'Empresa sintética',
    location: 'Capital Federal, Argentina', modality: 'Híbrido', seniority: 'Junior',
    job_type: 'Full-time', published_date: '22-12-2026',
    description_text: 'Buscamos una persona para probar el sistema.\nRequisitos: SQL y pruebas manuales.',
    url: 'https://www.bumeran.com.ar/empleos/analista-de-pruebas-91001.html?utm_source=prueba',
};
const start = jest.fn();
const call = jest.fn();
const get = jest.fn();
const abort = jest.fn();
const listItems = jest.fn();
const tokenPrevio = process.env.APIFY_TOKEN;

beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-12-27T15:00:00Z'));
    process.env.APIFY_TOKEN = 'token-sintetico';
    clienteApify.actor.mockReturnValue({ start, call });
    clienteApify.run.mockReturnValue({ get, abort });
    clienteApify.dataset.mockReturnValue({ listItems });
    start.mockResolvedValue({ id: 'run-189', status: 'SUCCEEDED', defaultDatasetId: 'dataset-189' });
    listItems.mockResolvedValue({ items: [oferta], total: 1 });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (tokenPrevio === undefined) delete process.env.APIFY_TOKEN;
    else process.env.APIFY_TOKEN = tokenPrevio;
});

test('una consulta argentina priorizada, una única ejecución y topes de entrada y PPE separados', async () => {
    const opciones = { terminos: ['C#', 'c-sharp', 'QA manual'], maxResultados: 5 };
    const { resumen } = resolverConfiguracion('bumeran', opciones);
    const resultado = await ejecutarScrapingBumeran(opciones);
    const startUrl = 'https://www.bumeran.com.ar/empleos-busqueda-c-sharp.html';
    expect(resumen.consultasEfectivas).toEqual(['c-sharp']);
    expect(resumen.filtros.urls).toEqual([startUrl]);
    expect(clienteApify.actor.mock.calls).toEqual([['shahidirfan/bumeran-jobs-scraper']]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(
        { startUrl, collectDetails: true, results_wanted: 5, max_pages: 2, proxyConfiguration: { useApifyProxy: false } },
        { timeout: 120, waitForFinish: 0, restartOnError: false, maxTotalChargeUsd: 0.0055, forcePermissionLevel: 'LIMITED_PERMISSIONS' }
    );
    expect(call).not.toHaveBeenCalled();
    expect(resultado.metricas).toMatchObject({ consultasEjecutadas: 1, consultasOmitidas: 1, totalCrudos: 1,
        resultadosConsultas: [{ consulta: startUrl, totalCrudos: 1, totalElegibles: 1 }] });
});

test('el Actor recibe exactamente el input regional previsto, sin URL ni una segunda consulta', async () => {
    const { opciones, resumen } = resolverConfiguracion('bumeran', {
        terminos: ['C# junior', 'QA manual'], maxResultados: 1, maxPaginasPorTermino: 8,
    }, { zonas_preferidas: [' Córdoba ', 'Mendoza'] }, { previsualizacion: true });
    const resultado = await ejecutarScrapingBumeran(opciones);
    const input = { keyword: 'C# junior', location: 'Córdoba', collectDetails: true, results_wanted: 1,
        max_pages: 1, proxyConfiguration: { useApifyProxy: false } };
    expect(start.mock.calls).toEqual([[input, {
        timeout: 120, waitForFinish: 0, restartOnError: false, maxTotalChargeUsd: 0.0015, forcePermissionLevel: 'LIMITED_PERMISSIONS',
    }]]);
    expect(resumen.filtros.inputActor).toEqual(input);
    expect(resumen.filtros).not.toHaveProperty('urls');
    expect(resumen.consultasEfectivas).toEqual(['C# junior']);
    expect(call).not.toHaveBeenCalled();
    expect(resultado.metricas).toMatchObject({
        consultasEjecutadas: 1, consultasOmitidas: 1, totalCrudos: 1, totalElegibles: 1,
        resultadosConsultas: [{ consulta: 'C# junior — Córdoba', totalCrudos: 1, totalElegibles: 1 }],
    });
});

test('el SDK instalado envía el tope en el POST y no lo reintenta ante 429', async () => {
    jest.useRealTimers();
    const peticiones = [];
    const servidor = createServer(async (req, res) => {
        const bloques = [];
        for await (const bloque of req) bloques.push(bloque);
        peticiones.push({ metodo: req.method, url: new URL(req.url, 'http://127.0.0.1'),
            cuerpo: JSON.parse(Buffer.concat(bloques).toString()) });
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { type: 'rate-limit-exceeded', message: 'Límite sintético' } }));
    });
    await new Promise((resolve, reject) => servidor.once('error', reject).listen(0, '127.0.0.1', resolve));
    try {
        const { ApifyClient } = jest.requireActual('apify-client');
        const sdk = new ApifyClient({ baseUrl: `http://127.0.0.1:${servidor.address().port}`, maxRetries: 0, timeoutSecs: 2 });
        const input = { startUrl: 'https://www.bumeran.com.ar/empleos-busqueda-qa.html', results_wanted: 1 };
        await expect(sdk.actor('shahidirfan/bumeran-jobs-scraper').start(input, { maxTotalChargeUsd: 0.0015,
            forcePermissionLevel: 'LIMITED_PERMISSIONS', restartOnError: false, waitForFinish: 0 }))
            .rejects.toMatchObject({ statusCode: 429 });
        expect(peticiones).toHaveLength(1);
        const [peticion] = peticiones;
        expect(peticion.metodo).toBe('POST');
        expect(peticion.url.pathname).toBe('/v2/acts/shahidirfan~bumeran-jobs-scraper/runs');
        expect(Object.fromEntries(peticion.url.searchParams)).toMatchObject({ maxTotalChargeUsd: '0.0015',
            forcePermissionLevel: 'LIMITED_PERMISSIONS', restartOnError: '0', waitForFinish: '0' });
        expect(peticion.url.searchParams.has('maxItems')).toBe(false);
        expect(peticion.cuerpo).toEqual(input);
    } finally {
        await new Promise(resolve => servidor.close(resolve));
    }
});

test('mapea el contrato, mantiene el texto y no acredita completitud si el proveedor no la informa', () => {
    expect(normalizarOfertaBumeran(oferta)).toMatchObject({
        titulo: oferta.title, empresa: oferta.company, ubicacion: oferta.location, modalidad: 'hibrido',
        identidad_canonica: 'bumeran:91001', nivel_requerido: 'junior', descripcion: oferta.description_text,
        descripcion_completitud: 'desconocida', origen_descripcion: 'scraper',
        fecha_publicacion: new Date('2026-12-22T03:00:00Z'),
        datos_crudos: { job_type: 'Full-time', url_original: oferta.url },
    });
    expect(normalizarOfertaBumeran({ ...oferta, description_text: 'Buscamos una persona…' }))
        .toMatchObject({ descripcion: 'Buscamos una persona…', descripcion_completitud: 'parcial' });
    expect(normalizarOfertaBumeran({ ...oferta, description_text: '  ', published_date: '31-11-2026' }))
        .toMatchObject({ descripcion: null, descripcion_completitud: 'ausente', fecha_publicacion: null });
});

test('consolida por ID, no reemplaza el mejor texto por un extracto más largo y conserva fechas desconocidas', async () => {
    listItems.mockResolvedValue({ items: [oferta, {
        ...oferta, url: 'https://www.bumeran.com.ar/empleos/otro-slug-91001.html',
        description_text: `${'Texto de tarjeta '.repeat(20)}…`,
    }, {
        ...oferta, id: 91002, url: 'https://www.bumeran.com.ar/empleos/otra-91002.html', published_date: null,
    }, {
        ...oferta, id: 91003, url: 'https://www.bumeran.com.ar/empleos/antigua-91003.html', published_date: '01-10-2026',
    }, {
        ...oferta, id: 91004, url: 'https://www.bumeran.com.ar/empleos/otra-91004.html', published_date: '24-12-2026',
    }, { ...oferta, title: '' }], total: 6 });
    const resultado = await ejecutarScrapingBumeran({ maxResultados: 2 });
    expect(resultado.map(item => [item.identidad_canonica, item.descripcion])).toEqual([
        ['bumeran:91001', oferta.description_text], ['bumeran:91002', oferta.description_text],
    ]);
    expect(resultado[1].fecha_publicacion).toBeNull();
    expect(resultado.metricas).toMatchObject({ estado: 'parcial', totalCrudos: 6, totalElegibles: 2,
        duplicadasDescartadas: 1, antiguasDescartadas: 1, sinFechaConocida: 1,
        errores: [{ tipo: 'respuesta_invalida', mensaje: 'No pude normalizar 1 oferta(s) de Bumeran.' }] });
});

test.each([[{ statusCode: 403 }, 'http'], [{ statusCode: 429 }, 'limite_solicitudes'], [{ code: 'ETIMEDOUT' }, 'timeout']])(
    'un fallo pre-ID %j no reintenta ni cancela', async (error, tipo) => {
        start.mockRejectedValue(Object.assign(new Error('detalle privado'), error));
        const resultado = await ejecutarScrapingBumeran();
        expect(resultado).toEqual([]);
        expect(resultado.metricas.errores).toEqual([expect.objectContaining({ tipo,
            mensaje: expect.stringMatching(/No recibí un run ID; no intenté cancelación remota/) })]);
        expect(start).toHaveBeenCalledTimes(1);
        expect(call).not.toHaveBeenCalled();
        expect(clienteApify.run).not.toHaveBeenCalled();
        expect(clienteApify.dataset).not.toHaveBeenCalled();
        expect(JSON.stringify(resultado.metricas)).not.toContain('detalle privado');
    }
);

test('un timeout después del ID no se confunde con un fallo de inicio', async () => {
    start.mockResolvedValue({ id: 'run-189', status: 'RUNNING' });
    get.mockRejectedValue(Object.assign(new Error('detalle privado'), { code: 'ETIMEDOUT' }));
    abort.mockResolvedValue({ status: 'ABORTED' });
    const pendiente = ejecutarScrapingBumeran();
    await jest.advanceTimersByTimeAsync(1000);
    const resultado = await pendiente;
    expect(resultado.metricas).toMatchObject({ estado: 'timeout', errores: [{ tipo: 'timeout', mensaje: 'Alcancé el tiempo máximo permitido.' }] });
    expect(start).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(clienteApify.run.mock.calls).toEqual([['run-189'], ['run-189']]);
});

test('distingue dataset vacío, faltante, paginado y un fallo de lectura con run terminal', async () => {
    listItems.mockResolvedValueOnce({ items: [], total: 0 });
    expect((await ejecutarScrapingBumeran()).metricas).toMatchObject({ estado: 'sin_resultados', errores: [] });
    listItems.mockResolvedValueOnce({ items: [oferta], total: 2 });
    expect((await ejecutarScrapingBumeran()).metricas).toMatchObject({ estado: 'parcial', totalCrudos: 1,
        errores: [expect.objectContaining({ tipo: 'respuesta_invalida' })] });
    listItems.mockRejectedValueOnce(Object.assign(new Error('detalle privado'), { statusCode: 429 }));
    expect((await ejecutarScrapingBumeran()).metricas).toMatchObject({ estado: 'error', errores: [expect.objectContaining({ tipo: 'limite_solicitudes', codigoHttp: 429 })] });
    start.mockResolvedValueOnce({ id: 'run-189', status: 'SUCCEEDED' });
    expect((await ejecutarScrapingBumeran()).metricas).toMatchObject({ estado: 'error', errores: [expect.objectContaining({ tipo: 'respuesta_invalida' })] });
    expect(start).toHaveBeenCalledTimes(4);
    expect(listItems).toHaveBeenCalledTimes(3);
    expect(abort).not.toHaveBeenCalled();
});
