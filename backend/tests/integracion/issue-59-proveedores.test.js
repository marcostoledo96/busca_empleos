const { prepararBase, validarEntorno, TOKEN } = require('../helpers/issue-57-entorno');
const { crearProveedores, cerrarRed } = require('../helpers/issue-57-proveedores');
const { prepararControles, esperarTerminal } = require('../helpers/issue-57-runtime');
const request = require('supertest');

// Reutilizo el aislamiento #57; reemplazo únicamente el SDK externo, no servicios ni modelos.
const proveedores = crearProveedores();
const llamadas = [];
let fallar = false;
let rechazoBumeran;
const errorBumeran = () => Object.assign(new Error('HTTP sintético privado'), { statusCode: 403 });
let ofertaBumeran;
const apifyGeneral = new proveedores.modulos['apify-client'].ApifyClient();
let descripcion = 'Buscamos desarrollador junior para trabajar en nuestro equipo de aplicaciones. Ofrecemos capacitación y acompañamiento.';
class ApifySintetico {
    actor(id) {
        if (id === 'shahidirfan/bumeran-jobs-scraper') return { start: async input => {
            llamadas.push(input);
            if (rechazoBumeran === 'inicio') throw errorBumeran();
            return { id: 'run-bumeran-189', status: 'SUCCEEDED', defaultDatasetId: 'dataset-bumeran-189' };
        } };
        if (id !== 'bYSAbQqxwImLaf2nb') return apifyGeneral.actor(id);
        return { call: async input => {
            llamadas.push(input);
            if (fallar) throw Object.assign(new Error('HTTP sintético'), { statusCode: 503 });
            return { id: 'run-59', status: 'SUCCEEDED', defaultDatasetId: 'dataset-59' };
        } };
    }
    dataset(id) {
        if (id === 'dataset-bumeran-189') return { listItems: async () => {
            if (rechazoBumeran === 'dataset') throw errorBumeran();
            return { items: [ofertaBumeran], total: 1 };
        } };
        if (id !== 'dataset-59') return apifyGeneral.dataset(id);
        const oferta = { jobUrl: 'https://www.glassdoor.com.ar/job-listing/desarrollo-sintetico.htm?jl=590001',
            title: 'Desarrollador Junior', company: { companyName: 'Empresa sintética' },
            location_city: 'Buenos Aires', remoteWorkTypes: ['Remote'], description_text: descripcion,
            datePublished: new Date().toISOString() };
        return { listItems: async () => ({ items: [oferta, oferta] }) };
    }
}
for (const nombre of ['dotenv', 'node-cron', 'nodemailer']) jest.doMock(nombre, () => proveedores.modulos[nombre]);
jest.doMock('apify-client', () => ({ ApifyClient: ApifySintetico }));
jest.doMock('../../src/config/firebase-admin', () => proveedores.modulos.firebase);
jest.setTimeout(20000);

describe('Issue59 — Express → Glassdoor real → PostgreSQL15 aislado', () => {
    let pool;
    let esquema;
    let app;
    let controles;
    let restaurar;
    const obtener = ruta => request(app).get(ruta).set('Authorization', `Bearer ${TOKEN}`);
    const buscar = () => request(app).post('/api/scraping/glassdoor').set('Authorization', `Bearer ${TOKEN}`)
        .send({ terminos: ['QA'], maxResultados: 1 });
    beforeAll(async () => {
        validarEntorno();
        restaurar = cerrarRed(proveedores);
        ({ pool, esquema } = await prepararBase());
        console.info(`[SQL59] Identidad y esquema verificados: PostgreSQL15; base=busca_empleos_issue57_test; usuario=busca_empleos_test; host=127.0.0.1; puerto=55457; esquema=${esquema}; guardas de entorno/.env/red activas; SDK externo simulado.`);
        controles = await prepararControles(pool, esquema);
        await controles.reset();
        app = require('../../src/app');
    });
    afterAll(async () => {
        if (pool) {
            await pool.end();
            console.info('[SQL59] Pool PostgreSQL cerrado.');
        }
        restaurar?.();
    });
    test('resuelvo override, deduplico y contabilizo nueva/actualizada/reaparecida sin perder seguimiento', async () => {
        const nueva = await buscar();
        expect(nueva.status).toBe(200);
        expect(nueva.body.datos).toMatchObject({ estado: 'completada', ofertas_nuevas: 1,
            duplicadasDescartadas: 1, total_crudos: 2, historial: { guardado: true } });
        expect(llamadas[0]).toMatchObject({ keywords: ['QA'], maxItems: 1, country: 'Argentina', datePosted: '14' });
        const lista = await obtener('/api/ofertas');
        expect(lista.status).toBe(200);
        expect(lista.body.datos).toHaveLength(1);
        const inicial = lista.body.datos[0];
        expect(inicial).toMatchObject({ titulo: 'Desarrollador Junior', plataforma: 'glassdoor', modalidad: 'remoto' });
        const manual = await request(app).patch(`/api/ofertas/${inicial.id}/seguimiento`)
            .set('Authorization', `Bearer ${TOKEN}`).send({ nota_postulacion: 'Nota sintética que conservo.' });
        expect(manual.status).toBe(200);
        descripcion += ' También ofrecemos formación adicional en pruebas automatizadas y revisión de código.';
        const actualizada = await buscar();
        expect(actualizada.status).toBe(200);
        expect(actualizada.body.datos).toMatchObject({ ofertas_nuevas: 0, ofertas_actualizadas: 1, ofertas_reapariciones: 0 });
        await pool.query("UPDATE ofertas SET fecha_ultima_extraccion=NOW()-INTERVAL '40 days' WHERE id=$1", [inicial.id]);
        const reaparecida = await buscar();
        expect(reaparecida.status).toBe(200);
        expect(reaparecida.body.datos).toMatchObject({ ofertas_nuevas: 0, ofertas_reapariciones: 1 });
        const posterior = (await obtener('/api/ofertas')).body.datos;
        expect(posterior).toHaveLength(1);
        expect(posterior[0]).toMatchObject({ id: inicial.id, nota_postulacion: 'Nota sintética que conservo.' });
        const historial = await obtener('/api/automatizacion/historial');
        expect(historial.status).toBe(200);
        expect(historial.body.datos).toHaveLength(3);
        expect(historial.body.datos.every(item => item.estado === 'completada')).toBe(true);
        expect((await pool.query('SELECT current_schema() AS esquema')).rows[0].esquema).toBe(esquema);
        expect((await pool.query('SELECT terminos_busqueda FROM preferencias WHERE id=1')).rows[0].terminos_busqueda).toEqual(['desarrollo junior']);
        expect((await pool.query('SELECT * FROM configuracion_cron WHERE activo')).rows).toEqual([]);
        expect(proveedores.inesperadas).toEqual([]);
    });
    test('un error del proveedor conserva ofertas y seguimiento y queda visible en historial', async () => {
        const antes = (await obtener('/api/ofertas')).body.datos;
        fallar = true;
        const fallo = await buscar();
        expect(fallo.status).toBe(502);
        expect(fallo.body.datos).toMatchObject({ estado: 'error', ofertas_nuevas: 0,
            errores: expect.arrayContaining([expect.objectContaining({ tipo: 'http', codigoHttp: 503 })]) });
        expect((await obtener('/api/ofertas')).body.datos).toEqual(antes);
        expect((await obtener('/api/automatizacion/historial')).body.datos[0].estado).toBe('error');
        expect(proveedores.inesperadas).toEqual([]);
    });
    test('issue71: HTTP403 de Bumeran conserva oferta, seguimiento e historial fiel en individual y ciclo parcial', async () => {
        fallar = false;
        rechazoBumeran = 'inicio';
        const preferencias = await request(app).put('/api/preferencias').set('Authorization', `Bearer ${TOKEN}`)
            .send({ zonas_preferidas: ['Mendoza', 'CABA'] });
        expect(preferencias.status).toBe(200);
        const antes = (await obtener('/api/ofertas')).body.datos;
        expect(antes).toHaveLength(1);
        const historialAntes = (await obtener('/api/automatizacion/historial')).body.datos;
        const errorHistorialEsperado = { tipo: 'http', codigoHttp: 403, faseActor: 'sin_run_id' };
        const errorEsperado = { ...errorHistorialEsperado,
            mensaje: 'El proveedor rechazó el inicio del Actor. No recibí un run ID; no intenté cancelación remota.' };
        const inicioLlamadas = llamadas.length;
        const individual = await request(app).post('/api/scraping/bumeran').set('Authorization', `Bearer ${TOKEN}`)
            .send({ terminos: ['programador', 'qa', 'tester', 'desarrollador', 'full stack', 'frontend', 'soporte tecnico', 'help desk', 'it', 'support'] });
        expect(individual.status).toBe(502);
        expect(individual.body.datos).toMatchObject({ estado: 'error', ofertas_nuevas: 0, ofertas_actualizadas: 0,
            ofertas_reapariciones: 0, errores: [errorEsperado], historial: { guardado: true } });
        expect(individual.body.datos.errores).toEqual([errorEsperado]);
        expect(llamadas).toHaveLength(inicioLlamadas + 1);
        expect((await obtener('/api/ofertas')).body.datos).toEqual(antes);
        const historialTrasIndividual = (await obtener('/api/automatizacion/historial')).body.datos;
        expect(historialTrasIndividual.slice(1)).toEqual(historialAntes);
        const historialIndividual = historialTrasIndividual[0];
        expect(historialIndividual).toMatchObject({ estado: 'error', resumen: {
            fuentes: [expect.objectContaining({ plataforma: 'bumeran', estado: 'error' })] } });
        const fuenteIndividual = historialIndividual.resumen.fuentes[0];
        expect(fuenteIndividual.errores).toEqual([errorHistorialEsperado]);
        expect(fuenteIndividual.resultadosConsultas).toHaveLength(1);
        for (const consulta of fuenteIndividual.resultadosConsultas) {
            expect(consulta.estado).toBe('error');
            expect(consulta.errores).toEqual([errorHistorialEsperado]);
        }
        rechazoBumeran = 'dataset';
        const llamadasAntesDelCiclo = llamadas.length;
        const ciclo = await request(app).post('/api/automatizacion/ejecutar').set('Authorization', `Bearer ${TOKEN}`).send({});
        expect(ciclo.status).toBe(202);
        const progreso = await esperarTerminal(() => obtener('/api/automatizacion/progreso'));
        expect(progreso.activo).toBe(false);
        const historialTrasCiclo = (await obtener('/api/automatizacion/historial')).body.datos;
        expect(historialTrasCiclo.slice(1)).toEqual(historialTrasIndividual);
        const historialCiclo = historialTrasCiclo[0];
        expect(historialCiclo).toMatchObject({ estado: 'parcial', resumen: { estadoScraping: 'parcial',
            fuentes: expect.arrayContaining([expect.objectContaining({ plataforma: 'bumeran', estado: 'error' })]) } });
        const fuenteCiclo = historialCiclo.resumen.fuentes.find(fuente => fuente.plataforma === 'bumeran');
        const errorPostId = { tipo: 'http', codigoHttp: 403, faseActor: 'con_run_id' };
        expect(fuenteCiclo.errores).toEqual([errorPostId]);
        expect(fuenteCiclo.resultadosConsultas).toMatchObject([{
            consulta: 'desarrollo junior — Mendoza', estado: 'error', errores: [errorPostId],
        }]);
        expect(llamadas.slice(llamadasAntesDelCiclo).filter(input => input.collectDetails === true)).toEqual([{
            keyword: 'desarrollo junior', location: 'Mendoza', collectDetails: true, results_wanted: 50,
            max_pages: 2, proxyConfiguration: { useApifyProxy: false },
        }]);
        expect(JSON.stringify(historialTrasCiclo)).not.toMatch(/run-bumeran-189|HTTP sintético privado|cancelación/);
        const posterior = (await obtener('/api/ofertas')).body.datos;
        expect(posterior.find(oferta => oferta.id === antes[0].id)).toMatchObject({
            id: antes[0].id, nota_postulacion: antes[0].nota_postulacion,
            estado_postulacion: antes[0].estado_postulacion, fecha_postulacion: antes[0].fecha_postulacion,
        });
        expect(proveedores.inesperadas).toEqual([]);
    });
    test('issue189: el override regional reemplaza el perfil en un único despacho individual', async () => {
        rechazoBumeran = 'inicio';
        const antes = (await obtener('/api/ofertas')).body.datos;
        const inicioLlamadas = llamadas.length;
        const individual = await request(app).post('/api/scraping/bumeran').set('Authorization', `Bearer ${TOKEN}`)
            .send({ terminos: ['QA manual', 'soporte IT'], ubicacion: 'Córdoba', maxResultados: 1 });
        expect(individual.status).toBe(502);
        const input = { keyword: 'QA manual', location: 'Córdoba', collectDetails: true, results_wanted: 1,
            max_pages: 1, proxyConfiguration: { useApifyProxy: false } };
        expect(llamadas.slice(inicioLlamadas)).toEqual([input]);
        expect(individual.body.datos.configuracion).toMatchObject({ ubicacion: ['Córdoba'], consultasEfectivas: ['QA manual'],
            origen: { ubicacion: 'ejecucion' }, filtros: { inputActor: input } });
        expect((await obtener('/api/ofertas')).body.datos).toEqual(antes);
        expect(proveedores.inesperadas).toEqual([]);
    });
    test('issue189: un extracto más largo y un error de guardado no degradan la oferta ni su decisión', async () => {
        rechazoBumeran = undefined;
        const buscarBumeran = () => request(app).post('/api/scraping/bumeran').set('Authorization', `Bearer ${TOKEN}`)
            .send({ terminos: ['QA manual'], maxResultados: 1 });
        const fecha = new Date().toISOString().slice(0, 10).split('-').reverse().join('-');
        const texto = 'Buscamos una persona para probar aplicaciones. Requisitos: SQL y pruebas manuales.';
        ofertaBumeran = { id: 18901, url: 'https://www.bumeran.com.ar/empleos/analista-18901.html',
            title: 'Analista de pruebas', company: 'Empresa sintética', published_date: fecha, description_text: texto };
        const alta = await buscarBumeran();
        expect(alta.status).toBe(200);
        expect(alta.body.datos).toMatchObject({ ofertas_nuevas: 1, historial: { guardado: true } });
        const { id } = (await obtener('/api/ofertas')).body.datos.find(item => item.plataforma === 'bumeran');
        const ruta = `/api/ofertas/${id}`;
        const seguimiento = await request(app).patch(`${ruta}/seguimiento`).set('Authorization', `Bearer ${TOKEN}`)
            .send({ nota_postulacion: 'Nota sintética de Bumeran.' });
        expect(seguimiento.status).toBe(200);
        await pool.query("UPDATE ofertas SET estado_evaluacion='aprobada', razon_evaluacion=$2 WHERE id=$1", [id, 'Decisión sintética']);
        const antes = (await obtener(ruta)).body.datos;
        expect(antes).toMatchObject({ descripcion: texto, estado_evaluacion: 'aprobada',
            nota_postulacion: 'Nota sintética de Bumeran.' });
        expect(antes.fecha_publicacion).not.toBeNull();

        ofertaBumeran = { ...ofertaBumeran, url: 'https://www.bumeran.com.ar/empleos/analista-renombrado-18901.html',
            description_text: `${'Extracto repetido de tarjeta. '.repeat(10)}…`, published_date: null };
        const repetida = await buscarBumeran();
        expect(repetida.status).toBe(200);
        expect(repetida.body.datos).toMatchObject({ ofertas_nuevas: 0, ofertas_actualizadas: 0, historial: { guardado: true } });
        const posterior = (await obtener(ruta)).body.datos;
        expect(posterior).toMatchObject({ descripcion: texto, estado_evaluacion: antes.estado_evaluacion,
            nota_postulacion: antes.nota_postulacion, fecha_publicacion: antes.fecha_publicacion });
        expect((await obtener('/api/ofertas')).body.datos.filter(item => item.plataforma === 'bumeran')).toHaveLength(1);

        await controles.fallo('persistencia');
        try {
            const fallo = await buscarBumeran();
            expect(fallo.status).toBe(500);
            expect(fallo.body.datos).toMatchObject({ estado: 'error', ofertas_nuevas: 0,
                errores: expect.arrayContaining([expect.objectContaining({ tipo: 'persistencia' })]), historial: { guardado: true } });
            expect((await obtener(ruta)).body.datos).toEqual(posterior);
            expect((await obtener('/api/automatizacion/historial')).body.datos[0].estado).toBe('error');
        } finally {
            await controles.fallo('ninguno');
        }
        expect(proveedores.inesperadas).toEqual([]);
    });

    test('issue189: Interior tiene un fallback nacional visible e idéntico al único despacho', async () => {
        rechazoBumeran = 'inicio';
        const auth = `Bearer ${TOKEN}`;
        expect((await request(app).put('/api/preferencias').set('Authorization', auth)
            .send({ zonas_preferidas: ['Interior'] })).status).toBe(200);
        const inicio = llamadas.length;
        const previa = await obtener('/api/scraping/previsualizacion');
        expect(previa.status).toBe(200);
        const configuracion = previa.body.datos.plataformas.find(item => item.plataforma === 'bumeran');
        expect(llamadas).toHaveLength(inicio);
        const resultado = await request(app).post('/api/scraping/bumeran').set('Authorization', auth).send({});
        expect(resultado.status).toBe(502);
        expect(resultado.body.datos.configuracion).toEqual(configuracion);
        const input = configuracion.filtros.inputActor;
        expect(input).toMatchObject({ startUrl: expect.stringMatching(/^https:\/\/www\.bumeran\.com\.ar\//) });
        expect(input).not.toHaveProperty('location');
        expect(llamadas.slice(inicio)).toEqual([input]);
        expect(JSON.stringify(configuracion)).toMatch(/Interior[^\n]*nacional|nacional[^\n]*Interior/i);
        expect(proveedores.inesperadas).toEqual([]);
    });

    test.each(['Buenos Aires', 'Córdoba'])('issue189: conservo el perfil persistido %s, Argentina en preview, POST y ciclo', async ciudad => {
        rechazoBumeran = 'inicio';
        const auth = `Bearer ${TOKEN}`;
        const zonas = [`${ciudad}, Argentina`];
        expect((await request(app).put('/api/preferencias').set('Authorization', auth)
            .send({ zonas_preferidas: zonas })).status).toBe(200);
        expect((await obtener('/api/preferencias')).body.datos.zonas_preferidas).toEqual(zonas);
        const inicio = llamadas.length;
        const previa = await obtener('/api/scraping/previsualizacion');
        expect(previa.status).toBe(200);
        const configuracion = previa.body.datos.plataformas.find(item => item.plataforma === 'bumeran');
        expect(llamadas).toHaveLength(inicio);
        expect(configuracion).toMatchObject({ ejecutable: true, ubicacion: [ciudad], origen: { ubicacion: 'preferencias' } });
        const input = configuracion.filtros.inputActor;
        expect(input).toMatchObject({ keyword: 'desarrollo junior', location: ciudad });
        expect(input).not.toHaveProperty('startUrl');
        const individual = await request(app).post('/api/scraping/bumeran').set('Authorization', auth).send({});
        expect(individual.status).toBe(502);
        expect(individual.body.datos.configuracion).toEqual(configuracion);
        expect(llamadas.slice(inicio)).toEqual([input]);

        const antesCiclo = llamadas.length;
        const ciclo = await request(app).post('/api/automatizacion/ejecutar').set('Authorization', auth).send({});
        expect(ciclo.status).toBe(202);
        expect((await esperarTerminal(() => obtener('/api/automatizacion/progreso'))).activo).toBe(false);
        const fuente = (await obtener('/api/automatizacion/historial')).body.datos[0].resumen.fuentes
            .find(item => item.plataforma === 'bumeran');
        expect(fuente).toMatchObject({ estado: 'error', resultadosConsultas: [
            { consulta: `desarrollo junior — ${ciudad}`, errores: [{ tipo: 'http', codigoHttp: 403, faseActor: 'sin_run_id' }] },
        ] });
        expect(llamadas.slice(antesCiclo).filter(item => item.collectDetails === true)).toEqual([input]);
        expect((await obtener('/api/preferencias')).body.datos.zonas_preferidas).toEqual(zonas);
        expect(proveedores.inesperadas).toEqual([]);
    });

    test.each(['Santiago de Chile', 'Córdoba, España'])('issue189: rechazo %s sin despacho, ofertas ni historial nuevo', async ubicacion => {
        const inicio = llamadas.length;
        const ofertas = await obtener('/api/ofertas');
        const historial = await obtener('/api/automatizacion/historial');
        const respuesta = await request(app).post('/api/scraping/bumeran').set('Authorization', `Bearer ${TOKEN}`)
            .send({ terminos: ['QA manual'], ubicacion, maxResultados: 1 });
        expect(respuesta.status).toBe(400);
        expect(JSON.stringify(respuesta.body)).toMatch(/ubicaci[oó]n/i);
        expect(llamadas).toHaveLength(inicio);
        expect((await obtener('/api/ofertas')).body).toEqual(ofertas.body);
        expect((await obtener('/api/automatizacion/historial')).body).toEqual(historial.body);
        expect(proveedores.inesperadas).toEqual([]);
    });

    test('issue189: las variantes de seniority ausente preservan la decisión expuesta por la API', async () => {
        rechazoBumeran = undefined;
        const buscarBumeran = () => request(app).post('/api/scraping/bumeran').set('Authorization', `Bearer ${TOKEN}`)
            .send({ terminos: ['QA manual'], ubicacion: 'Argentina', maxResultados: 1 });
        ofertaBumeran = { id: 18902, url: 'https://www.bumeran.com.ar/empleos/analista-18902.html',
            title: 'Analista de pruebas', company: 'Empresa sintética',
            description_text: 'Buscamos una persona con experiencia en pruebas manuales y SQL.' };
        const alta = await buscarBumeran();
        expect(alta.status).toBe(200);
        expect(alta.body.datos.ofertas_nuevas).toBe(1);
        const { id } = (await obtener('/api/ofertas')).body.datos.find(item => item.url === ofertaBumeran.url);
        const ruta = `/api/ofertas/${id}`;
        await pool.query("UPDATE ofertas SET estado_evaluacion='aprobada', razon_evaluacion=$2 WHERE id=$1", [id, 'Decisión sintética R2']);
        const antes = (await obtener(ruta)).body.datos;
        expect(antes).toMatchObject({ id, nivel_requerido: null, estado_evaluacion: 'aprobada',
            razon_evaluacion: 'Decisión sintética R2', descripcion: ofertaBumeran.description_text });
        for (const seniority of ['No  especificado', 'No especificado.', 'Sin especificar']) {
            ofertaBumeran = { ...ofertaBumeran, description_text: '', seniority };
            const repetida = await buscarBumeran();
            expect(repetida.status).toBe(200);
            expect(repetida.body.datos).toMatchObject({ ofertas_nuevas: 0, ofertas_actualizadas: 0 });
            expect((await obtener(ruta)).body.datos).toMatchObject({ id, nivel_requerido: null,
                estado_evaluacion: antes.estado_evaluacion, razon_evaluacion: antes.razon_evaluacion,
                descripcion: antes.descripcion });
        }
        expect(proveedores.inesperadas).toEqual([]);
    });

});
