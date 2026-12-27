jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('dotenv', () => ({ config: jest.fn() }));
const pool = require('../../src/config/base-datos');
const { resolverConfiguracion, resolverConfiguraciones, leerPreferenciasBusqueda, validarOpciones } = require('../../src/servicios/servicio-configuracion-busqueda');
const terminos = ['soporte IT', 'mesa de ayuda'];

describe('Configuración común de búsquedas', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        pool.query.mockResolvedValue({ rows: [{ terminos_busqueda: terminos, zonas_preferidas: ['CABA', 'GBA Oeste'] }] });
    });

    test.each(['linkedin', 'computrabajo', 'indeed', 'bumeran', 'glassdoor', 'jooble', 'adzuna'])('%s usa términos guardados sin modificarlos', (id) => {
        const preferencias = { terminos_busqueda: terminos };
        const configuracion = resolverConfiguracion(id, {}, preferencias);
        expect(configuracion.opciones.terminos).toEqual(terminos);
        expect(configuracion.resumen.origen.terminos).toBe('preferencias');
        expect(preferencias).toEqual({ terminos_busqueda: terminos });
    });

    test('conservo defaults de lecturas normales sin fila, pero preview falla sin escribir', async () => {
        pool.query.mockResolvedValue({ rows: [] });
        expect(await leerPreferenciasBusqueda()).toEqual({});
        await expect(resolverConfiguraciones({}, { previsualizacion: true })).rejects.toMatchObject({ statusCode: 503,
            message: 'No pude leer las preferencias requeridas. No modifiqué datos.' });
        expect(pool.query).toHaveBeenCalledTimes(2);
        for (const llamada of pool.query.mock.calls) expect(llamada).toEqual(['SELECT * FROM preferencias WHERE id = $1', [1]]);
    });

    test('override prevalece solo para esta ejecución y defaults solo ante ausencia', () => {
        const preferencias = { terminos_busqueda: terminos };
        expect(resolverConfiguracion('linkedin', { terminos: ['QA'] }, preferencias).opciones.terminos).toEqual(['QA']);
        expect(preferencias.terminos_busqueda).toEqual(terminos);
        expect(resolverConfiguracion('linkedin', {}, {}).resumen.origen.terminos).toBe('defecto');
        expect(() => resolverConfiguracion('linkedin', { terminos: [] }, preferencias)).toThrow(/términos/i);
        expect(() => resolverConfiguracion('linkedin', {}, { terminos_busqueda: [] })).toThrow(/términos/i);
        expect(() => resolverConfiguracion('linkedin', {}, { terminos_busqueda: null })).toThrow(/términos/i);
    });

    test.each([
        null, [], 'texto', { terminos: null }, { terminos: 'QA' }, { terminos: [1] }, { terminos: [' '] },
        { terminos: Array(101).fill('QA') }, { terminos: ['x'.repeat(201)] },
        { maxResultados: 0 }, { maxResultados: -1 }, { maxResultados: 1.5 }, { maxResultados: '10' }, { maxResultados: 501 },
        { ubicacion: [] }, { ubicacion: '' }, { terminosBusqueda: ['QA'] }, { ubicaciones: [] },
        { terminos: ['QA'], terminos_busqueda: ['IT'] },
        { filtrarNivelLinkedin: 'no' }, { filtrar_nivel_linkedin: 1 },
    ])('rechazo opciones inválidas %j', (opciones) => {
        expect(() => validarOpciones(opciones)).toThrow();
    });

    test('alias válido, cap Adzuna y regiones realmente soportadas', () => {
        expect(resolverConfiguracion('linkedin', { terminos_busqueda: ['QA'] }, {}).opciones.terminos).toEqual(['QA']);
        expect(resolverConfiguracion('adzuna', { maxResultados: 500 }, {}).opciones.maxResultados).toBe(50);
        expect(resolverConfiguracion('linkedin', {}, { zonas_preferidas: ['CABA', 'GBA Oeste'] }).opciones.ubicaciones).toEqual(['CABA', 'GBA Oeste']);
        const glassdoor = resolverConfiguracion('glassdoor', {}, { zonas_preferidas: ['CABA'] });
        expect(glassdoor.resumen.ubicacion).toEqual(['Buenos Aires', 'Argentina']);
        expect(glassdoor.resumen.advertencias.join(' ')).toMatch(/zonas/i);
    });

    test('preview solo consulta, mapea objetivos en Remotive y RemoteOK sin inventar términos', async () => {
        const configuraciones = await resolverConfiguraciones({}, { previsualizacion: true });
        expect(pool.query).toHaveBeenCalledTimes(1);
        expect(pool.query.mock.calls[0][0]).toMatch(/^SELECT/);
        // Para 'soporte IT', Remotive debe mapear a customer-service y RemoteOK a support
        expect(configuraciones.remotive.resumen).toMatchObject({ filtros: { categoria: 'customer-service' } });
        expect(configuraciones.remoteok.resumen.filtros.tags).toContain('support');
        const motivos = {
            getonbrd: 'GetOnBrd requiere habilitación explícita mediante GETONBRD_ENABLED=true.',
            google_jobs: 'Desactivado por costo y baja utilidad',
            infojobs: 'Portal developers suspendido',
        };
        for (const [id, motivo] of Object.entries(motivos)) {
            expect(configuraciones[id].resumen).toMatchObject({ habilitada: false, ejecutable: false });
            expect(configuraciones[id].resumen.advertencias).toContain(motivo);
        }
        pool.query.mockResolvedValue({ rows: [{ terminos_busqueda: [] }] });
        const vacias = await resolverConfiguraciones({}, { previsualizacion: true });
        expect(vacias.linkedin.resumen.terminos).toEqual([]);
        expect(vacias.linkedin.resumen.ejecutable).toBe(false);
        await expect(resolverConfiguraciones()).rejects.toMatchObject({ status: 400 });
    });

    test.each([{ terminosInvalidos: ['###'] }, { terminosInvalidos: ['soporte IT', '###'] }])('Computrabajo rechaza términos sin consulta después de limpiar: %j', ({ terminosInvalidos }) => {
        expect(() => resolverConfiguracion('computrabajo', { terminos: terminosInvalidos }, {})).toThrow(/términos/i);
        const preview = resolverConfiguracion('computrabajo', { terminos: terminosInvalidos }, {}, { previsualizacion: true });
        expect(preview.resumen.ejecutable).toBe(false);
        expect(preview.resumen.advertencias.join(' ')).toMatch(/términos/i);
    });

    test.each(['indeed', 'bumeran', 'adzuna'])('%s sigue rechazando una transformación sin palabras utilizables', (id) => {
        expect(() => resolverConfiguracion(id, { terminos: ['###'] }, {})).toThrow(/términos/i);
    });

    test('jooble figura deshabilitada y no ejecutable con su motivo explícito', () => {
        const preview = resolverConfiguracion('jooble', {}, {}, { previsualizacion: true });
        expect(preview.resumen.habilitada).toBe(false);
        expect(preview.resumen.ejecutable).toBe(false);
        expect(preview.resumen.advertencias.join(' ')).toMatch(/Desactivado temporalmente.*Argentina/i);
    });

    test.each(['jooble', 'remoteok'])('%s informa que aplica un límite estricto sobre maxResultados', (id) => {
        const { resumen } = resolverConfiguracion(id, { maxResultados: 10 }, {});
        expect(resumen.maxResultados).toBe(10);
        expect(resumen.advertencias.join(' ')).toMatch(/límite estricto sobre maxResultados.*no superar 10/i);
    });

    test('batch ejecuta compatibles para QA y C# sin omitir', async () => {
        for (const termino of ['QA', 'C#']) {
            pool.query.mockResolvedValue({ rows: [{ terminos_busqueda: [termino] }] });
            const configuraciones = await resolverConfiguraciones({}, { omitirIncompatibles: true });
            expect(configuraciones.linkedin.resumen.motivoOmision).toBeUndefined();
            expect(configuraciones.computrabajo.resumen.motivoOmision).toBeUndefined();
            for (const id of ['indeed', 'bumeran', 'jooble', 'adzuna']) {
                expect(configuraciones[id].opciones.terminos).toEqual([termino]);
                expect(configuraciones[id].resumen.motivoOmision).toBeUndefined();
            }
        }
    });

    test('batch omite solamente incompatibilidad por fuente para ### sin reescribir términos', async () => {
        pool.query.mockResolvedValue({ rows: [{ terminos_busqueda: ['###'] }] });
        const configuraciones = await resolverConfiguraciones({}, { omitirIncompatibles: true });
        expect(configuraciones.linkedin.opciones.terminos).toEqual(['###']);
        expect(configuraciones.linkedin.resumen.motivoOmision).toBeUndefined();
        for (const id of ['indeed', 'bumeran', 'adzuna', 'computrabajo']) {
            expect(configuraciones[id].resumen.motivoOmision).toMatch(/no.*defaults/i);
            expect(configuraciones[id].resumen.advertencias).toContain(configuraciones[id].resumen.motivoOmision);
            try {
                resolverConfiguracion(id, { terminos: ['###'] });
                throw new Error('Esperaba incompatibilidad individual');
            } catch (error) {
                expect(error).toMatchObject({ status: 400, codigo: 'consulta_incompatible_fuente' });
            }
        }
        expect(configuraciones.glassdoor.resumen.motivoOmision).toBeUndefined();
        for (const id of ['getonbrd', 'google_jobs', 'infojobs']) {
            expect(configuraciones[id].resumen.motivoOmision).toBeUndefined();
        }
    });

    test.each([[], null, 3, [' '], Array(101).fill('QA')].map(guardados => ({ guardados })))('batch no convierte global inválido %j en omisiones', async ({ guardados }) => {
        pool.query.mockResolvedValue({ rows: [{ terminos_busqueda: guardados }] });
        await expect(resolverConfiguraciones({}, { omitirIncompatibles: true })).rejects.toMatchObject({ status: 400 });
    });

    test('credenciales ausentes no son incompatibilidad de consulta', () => {
        const original = process.env.JOOBLE_API_KEY;
        delete process.env.JOOBLE_API_KEY;
        try {
            const { resumen } = resolverConfiguracion('jooble', { terminos: ['soporte'] }, {}, { omitirIncompatibles: true });
            expect(resumen.ejecutable).toBe(false);
            expect(resumen.motivoOmision).toBeUndefined();
            expect(resumen.advertencias.join(' ')).toMatch(/API key/);
        } finally {
            if (original === undefined) delete process.env.JOOBLE_API_KEY;
            else process.env.JOOBLE_API_KEY = original;
        }
    });

    test('falla de lectura no habilita defaults silenciosos', async () => {
        pool.query.mockRejectedValue(new Error('sin conexión'));
        await expect(resolverConfiguraciones()).rejects.toMatchObject({ status: 503 });
    });

    test('LinkedIn permite activar y desactivar su filtro de nivel de experiencia', () => {
        const { construirUrlsLinkedin } = require('../../src/config/apify');
        const conFiltro = resolverConfiguracion('linkedin', { filtrarNivelLinkedin: true }, {});
        expect(conFiltro.opciones.filtrarNivelLinkedin).toBe(true);
        expect(conFiltro.resumen.filtros.nivelesExperiencia).toEqual(['internship', 'entry_level']);
        const urlsConFiltro = construirUrlsLinkedin(conFiltro.opciones);
        expect(urlsConFiltro.every(url => url.includes('f_E=1%2C2'))).toBe(true);

        const sinFiltro = resolverConfiguracion('linkedin', { filtrarNivelLinkedin: false }, {});
        expect(sinFiltro.opciones.filtrarNivelLinkedin).toBe(false);
        expect(sinFiltro.resumen.filtros.nivelesExperiencia).toEqual([]);
        expect(sinFiltro.resumen.advertencias.join(' ')).toMatch(/filtro de nivel.*desactivado/i);
        const urlsSinFiltro = construirUrlsLinkedin(sinFiltro.opciones);
        expect(urlsSinFiltro.some(url => url.includes('f_E='))).toBe(false);
    });

    test('resumen expone equivalenciasAplicadas y equivalenciasSugeridas separadas', () => {
        const { resumen } = resolverConfiguracion('bumeran', { terminos: ['QA manual', 'C#'] }, {});
        expect(resumen.equivalenciasAplicadas).toEqual({ 'C#': 'c-sharp' });
        expect(resumen.equivalenciasSugeridas['QA manual']).toEqual(['tester manual']);
        expect(resumen.equivalenciasSugeridas['C#']).toEqual(expect.arrayContaining(['c sharp', '.net']));
    });

    test('LinkedIn omite o rechaza términos vacíos al sanitizar (N-01)', async () => {
        // Individual con ??? lanza 400 con codigo consulta_incompatible_fuente
        expect(() => {
            resolverConfiguracion('linkedin', { terminos: ['???'] });
        }).toThrow(expect.objectContaining({ status: 400, codigo: 'consulta_incompatible_fuente' }));

        // Individual con "" lanza 400 con codigo consulta_incompatible_fuente
        expect(() => {
            resolverConfiguracion('linkedin', { terminos: ['""'] });
        }).toThrow(expect.objectContaining({ status: 400, codigo: 'consulta_incompatible_fuente' }));

        const originalToken = process.env.APIFY_TOKEN;
        try {
            process.env.APIFY_TOKEN = 'token_test';
            // Preview con ??? no es ejecutable y muestra motivoOmision
            const preview = resolverConfiguracion('linkedin', { terminos: ['???'] }, {}, { previsualizacion: true });
            expect(preview.resumen.ejecutable).toBe(false);
            expect(preview.resumen.motivoOmision).toMatch(/términos de búsqueda utilizables para LinkedIn/i);

            // Batch con ??? omite LinkedIn con motivoOmision sin abortar
            const batch = resolverConfiguracion('linkedin', { terminos: ['???'] }, {}, { omitirIncompatibles: true });
            expect(batch.resumen.ejecutable).toBe(false);
            expect(batch.resumen.motivoOmision).toMatch(/términos de búsqueda utilizables para LinkedIn/i);

            // Lista con término válido y término que queda vacío ('QA', '???') procesa el válido
            const mixto = resolverConfiguracion('linkedin', { terminos: ['QA', '???'] });
            expect(mixto.resumen.ejecutable).toBe(true);
            expect(mixto.resumen.motivoOmision).toBeUndefined();
            expect(mixto.opciones.terminos).toEqual(['QA']);
        } finally {
            if (originalToken === undefined) delete process.env.APIFY_TOKEN;
            else process.env.APIFY_TOKEN = originalToken;
        }
    });
});

test('LinkedIn aplica todas las zonas guardadas en URLs reales sin alterar filtros', () => {
    const { construirUrlsLinkedin } = require('../../src/config/apify');
    const { opciones } = resolverConfiguracion('linkedin', {}, { terminos_busqueda: terminos, zonas_preferidas: ['CABA', 'GBA Oeste'] });
    const urls = construirUrlsLinkedin(opciones);
    expect(urls).toHaveLength(4);
    expect(urls.some(url => url.includes('location=CABA'))).toBe(true);
    expect(urls.some(url => url.includes('location=GBA+Oeste'))).toBe(true);
    expect(urls.every(url => url.includes('f_E=1%2C2&f_TPR=r1209600'))).toBe(true);
});

// Completo la tabla sintética solicitada sin inventar equivalencias ni categorías.
describe('Issue59 — consultas representativas y preview', () => {
    test.each(['QA', 'IT', 'C#', '.NET', 'soporte IT', 'full stack node', 'Angular', 'programador',
        'desarrollador', 'secretario médico'])('preservo %s en preferencias, URLs y frases de actores', termino => {
        const preferencias = { terminos_busqueda: [termino], zonas_preferidas: ['CABA'] };
        const antes = JSON.stringify(preferencias);
        const linkedin = resolverConfiguracion('linkedin', {}, preferencias);
        const { construirUrlsLinkedin } = require('../../src/config/apify');
        const url = new URL(construirUrlsLinkedin(linkedin.opciones)[0]);
        expect(url.searchParams.get('keywords')).toBe(termino);
        expect(url.searchParams.get('location')).toBe('CABA');
        const frase = termino.includes(' ') ? `"${termino}"` : termino;
        expect(resolverConfiguracion('indeed', {}, preferencias).opciones.queryIndeed).toBe(frase);
        expect(resolverConfiguracion('jooble', {}, preferencias).opciones.consultasJooble).toEqual([termino]);
        expect(resolverConfiguracion('adzuna', {}, preferencias).opciones.consultasAdzuna).toEqual([frase]);
        expect(resolverConfiguracion('computrabajo', {}, preferencias).resumen.consultasEfectivas).toHaveLength(1);
        const regional = resolverConfiguracion('bumeran', {}, preferencias).resumen;
        expect(regional.consultasEfectivas).toEqual([termino]);
        expect(regional.filtros.inputActor).toMatchObject({ keyword: termino, location: 'CABA' });
        const nacional = resolverConfiguracion('bumeran', { ubicacion: 'Argentina' }, preferencias).resumen;
        expect(nacional.consultasEfectivas).toHaveLength(1);
        expect(new URL(nacional.filtros.urls[0]).hash).toBe('');
        expect(JSON.stringify(preferencias)).toBe(antes);
    });
    test('Jooble informa el mismo máximo de páginas que aplica el override de ejecución', () => {
        const configuracion = resolverConfiguracion('jooble', { terminos: ['QA'], maxPaginasPorTermino: 1 });
        expect(configuracion.opciones.maxPaginasPorTermino).toBe(1);
        expect(configuracion.resumen.filtros.maxPaginasPorTermino).toBe(1);
        expect(resolverConfiguracion('jooble', { terminos: ['QA'] }).resumen.filtros.maxPaginasPorTermino).toBe(2);
    });
    test.each([
        [{ ubicacion: ' Córdoba ' }, ['CABA'], 'Córdoba', 'ejecucion', 0],
        [{ ubicacion: 'Santiago del Estero' }, ['Interior'], 'Santiago del Estero', 'ejecucion', 0],
        [{ ubicacion: ' rio  GALLEGOS ' }, [], 'Río Gallegos', 'ejecucion', 0],
        [{ ubicacion: 'BUENOS  AIRES' }, [], 'Buenos Aires', 'ejecucion', 0],
        [{ ubicacion: 'Misiones' }, [], 'Misiones', 'ejecucion', 0],
        [{ ubicacion: 'Capital Federal' }, [], 'Capital Federal', 'ejecucion', 0],
        [{ ubicacion: 'Ciudad Autónoma de Buenos Aires' }, [], 'Ciudad Autónoma de Buenos Aires', 'ejecucion', 0],
        [{}, ['CABA'], 'CABA', 'preferencias', 0],
        [{}, ['Buenos Aires, Argentina'], 'Buenos Aires', 'preferencias', 0],
        [{ ubicaciones: [' cordoba , ARGENTINA ', 'Rosario, Argentina'] }, ['CABA'], 'Córdoba', 'ejecucion', 1],
        [{ ubicaciones: [' Rosario ', 'Córdoba'] }, ['CABA'], 'Rosario', 'ejecucion', 1],
        [{}, [' Mendoza ', 'CABA'], 'Mendoza', 'preferencias', 1],
        [{}, [], 'Argentina', 'defecto', 0],
        [{ ubicacion: ' argentina ' }, ['CABA'], 'Argentina', 'ejecucion', 0],
    ])('Bumeran resuelve una sola ubicación: %j con perfil %j', (override, zonas, area, origen, omitidas) => {
        const preferencias = { zonas_preferidas: zonas };
        const { opciones, resumen } = resolverConfiguracion('bumeran',
            { terminos: ['QA manual', 'soporte IT'], ...override }, preferencias, { previsualizacion: true });
        const nacional = area === 'Argentina';
        expect(resumen.ubicacion).toEqual([area]);
        expect(resumen.origen.ubicacion).toBe(origen);
        expect(resumen.consultasEfectivas).toEqual([nacional ? 'qa-manual' : 'QA manual']);
        expect(resumen.filtros.inputActor).toEqual({
            ...(nacional ? { startUrl: 'https://www.bumeran.com.ar/empleos-busqueda-qa-manual.html' } : { keyword: 'QA manual', location: area }),
            collectDetails: true, results_wanted: 50, max_pages: 2, proxyConfiguration: { useApifyProxy: false },
        });
        expect(opciones.ubicacion).toBe(origen === 'defecto' ? undefined : area);
        expect(opciones).not.toHaveProperty('ubicaciones');
        expect(preferencias.zonas_preferidas).toEqual(zonas);
        expect(resumen.advertencias.filter(aviso => /omito .*ubicaci/.test(aviso))).toEqual(omitidas
            ? [`Bumeran admite una ubicación por ejecución: uso la primera y omito ${omitidas} ubicación(es).`]
            : []);
    });
    test.each(['Interior', 'GBA Norte', 'GBA Sur', 'GBA Oeste'])('Bumeran avisa que la zona amplia %s usa URL nacional', zona => {
        const preferencias = { zonas_preferidas: [zona] };
        const entrada = { terminos: ['QA'] };
        const preview = resolverConfiguracion('bumeran', entrada, preferencias, { previsualizacion: true });
        expect(resolverConfiguracion('bumeran', entrada, preferencias)).toEqual(preview);
        expect(preview.opciones.ubicacion).toBe('Argentina');
        expect(preview.resumen.ubicacion).toEqual(['Argentina']);
        expect(preview.resumen.filtros.inputActor).toEqual({
            startUrl: 'https://www.bumeran.com.ar/empleos-busqueda-qa.html', collectDetails: true,
            results_wanted: 50, max_pages: 2, proxyConfiguration: { useApifyProxy: false },
        });
        expect(preview.resumen.advertencias).toContain(`«${zona}» es una zona del perfil, no una provincia o localidad: Bumeran usa una búsqueda nacional en Argentina.`);
    });
    test('Bumeran no oculta un override extranjero en una lista y batch conserva las otras fuentes', async () => {
        const entrada = { ubicaciones: ['Rosario', ' SANTIAGO  DE CHILE '] };
        const preferencias = { terminos_busqueda: ['QA'], zonas_preferidas: ['CABA'] };
        expect(() => resolverConfiguracion('bumeran', entrada, preferencias)).toThrow(expect.objectContaining({
            status: 400, codigo: 'ubicacion_incompatible_fuente', message: 'Bumeran requiere una provincia o localidad argentina.',
        }));
        pool.query.mockResolvedValue({ rows: [preferencias] });
        const batch = await resolverConfiguraciones(entrada, { omitirIncompatibles: true });
        expect(batch.bumeran.resumen).toMatchObject({ ejecutable: false, motivoOmision: 'Bumeran requiere una provincia o localidad argentina.' });
        expect(batch.bumeran.resumen.filtros).not.toHaveProperty('inputActor');
        expect(batch.linkedin).toEqual(resolverConfiguracion('linkedin', entrada, preferencias));
        expect(batch.computrabajo).toEqual(resolverConfiguracion('computrabajo', entrada, preferencias));
    });
    test('Bumeran no usa un destino extranjero guardado ni lo reemplaza en silencio', () => {
        const preferencias = { terminos_busqueda: ['QA'], zonas_preferidas: ['Santiago, Chile'] };
        const { resumen } = resolverConfiguracion('bumeran', {}, preferencias, { previsualizacion: true });
        expect(resumen).toMatchObject({ ejecutable: false, motivoOmision: 'Bumeran requiere una provincia o localidad argentina.' });
        expect(resumen.filtros).not.toHaveProperty('inputActor');
        expect(resumen.advertencias).toContain(resumen.motivoOmision);
    });
    test('Bumeran no adivina qué San Martín debe despachar ni resuelve calificadores libres', () => {
        const mensaje = 'Bumeran requiere una provincia o localidad argentina.';
        for (const ubicacion of [' San  Martin ', 'San Martín, Mendoza', 'San Martín, Argentina',
            'Córdoba, España', 'Madrid, Argentina', 'Córdoba, España, Argentina', 'Interior, Argentina']) {
            expect(() => resolverConfiguracion('bumeran', { ubicacion })).toThrow(expect.objectContaining({
                status: 400, codigo: 'ubicacion_incompatible_fuente', message: mensaje,
            }));
        }
    });
    test('Bumeran solo valida la primera zona guardada y omite únicamente su fuente si esa zona no es válida', async () => {
        const preferencias = { terminos_busqueda: ['QA'], zonas_preferidas: ['Villa General Belgrano', 'Lima, Perú'] };
        const { resumen } = resolverConfiguracion('bumeran', {}, preferencias);
        expect(resumen.filtros.inputActor.location).toBe('Villa General Belgrano');
        expect(resumen.advertencias).toContain('Bumeran admite una ubicación por ejecución: uso la primera y omito 1 ubicación(es).');
        const entrada = { ubicaciones: ['Villa General Belgrano', 'Lima, Perú'] };
        expect(() => resolverConfiguracion('bumeran', entrada, preferencias)).toThrow(expect.objectContaining({
            status: 400, codigo: 'ubicacion_incompatible_fuente',
        }));
        const perfilInvalido = { ...preferencias, zonas_preferidas: ['Lima, Perú', 'Villa General Belgrano'] };
        pool.query.mockResolvedValue({ rows: [perfilInvalido] });
        const batch = await resolverConfiguraciones({}, { omitirIncompatibles: true });
        const preview = await resolverConfiguraciones({}, { previsualizacion: true });
        expect(batch).toEqual(preview);
        expect(Object.values(batch).filter(p => p.resumen.motivoOmision).map(p => p.resumen.plataforma)).toEqual(['bumeran']);
        expect(batch.bumeran.resumen).toMatchObject({ ejecutable: false, ubicacion: [],
            motivoOmision: 'Bumeran requiere una provincia o localidad argentina.' });
        expect(batch.bumeran.resumen.filtros).not.toHaveProperty('inputActor');
        expect(batch.linkedin.resumen.ubicacion).toEqual(perfilInvalido.zonas_preferidas);
    });
    test('Bumeran informa el límite de resultados y el tope separado en Apify', () => {
        const configuracion = resolverConfiguracion('bumeran', { terminos: ['QA'], maxResultados: 2 });
        expect(configuracion.resumen.maxResultados).toBe(2);
        expect(configuracion.opciones.maxResultados).toBe(2);
        expect(configuracion.resumen.advertencias).toContain('Envío maxResultados al Actor y aplico un tope separado de cargo en Apify.');
    });
    test('recorto espacios y duplicados sin sustituir los términos guardados', () => {
        const preferencias = { terminos_busqueda: ['  secretario médico  ', 'QA', 'QA'] };
        const configuracion = resolverConfiguracion('indeed', {}, preferencias);
        expect(configuracion.resumen.terminos).toEqual(['secretario médico', 'QA']);
        expect(configuracion.opciones.queryIndeed).toBe('"secretario médico" OR QA');
        expect(preferencias.terminos_busqueda).toEqual(['  secretario médico  ', 'QA', 'QA']);
    });
    test('informo categorías incompatibles y ubicación ignorada sin reemplazarlas por defaults', () => {
        for (const id of ['remotive', 'remoteok']) {
            const configuracion = resolverConfiguracion(id, { terminos: ['secretario médico'], ubicacion: 'CABA' }, {}, { previsualizacion: true });
            expect(configuracion.resumen).toMatchObject({ ejecutable: false, consultasEfectivas: [], terminos: ['secretario médico'] });
            expect(configuracion.resumen.advertencias.join(' ')).toMatch(/ubicación/);
            expect(() => resolverConfiguracion(id, { terminos: ['secretario médico'] })).toThrow(/utilizables/);
        }
    });
});
