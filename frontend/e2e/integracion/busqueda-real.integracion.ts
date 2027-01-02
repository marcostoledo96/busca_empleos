import { test, expect, APIRequestContext, Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { abrirFiltrosMesa, abrirLateralMesa, abrirPanelMesa, cerrarFiltrosMesa, esperarSincronizadoMesa } from '../mesa-interacciones';

const requerirBackend = createRequire(`${process.cwd()}/../backend/package.json`);
const { validarEntorno, TOKEN } = requerirBackend('./tests/helpers/issue-57-entorno');
const { Pool } = requerirBackend('pg');
const cabeceras = { Authorization: `Bearer ${TOKEN}` };
const api = 'http://127.0.0.1:3057';

async function control(request: APIRequestContext, datos: object) {
    const respuesta = await request.post(`${api}/__issue57/control`, { headers: cabeceras, data: datos });
    expect(respuesta.status()).toBe(200);
    expect(await respuesta.json()).toEqual({ exito: true });
}

async function evidencia(request: APIRequestContext) {
    const respuesta = await request.get(`${api}/__issue57/evidencia`, { headers: cabeceras });
    expect(respuesta.status()).toBe(200);
    const datos = await respuesta.json();
    expect(datos.esquema.base).toBe('busca_empleos_issue57_test');
    expect(datos.esquema.nombre).toMatch(/^issue57_\d+_\d+$/);
    expect(datos.inesperadas).toEqual([]);
    expect(datos.cron.every((fila: { activo: boolean }) => !fila.activo)).toBe(true);
    expect(new Set(datos.ofertas.map((fila: { identidad_canonica: string }) => fila.identidad_canonica)).size).toBe(datos.ofertas.length);
    return datos;
}

async function sinDesborde(page: Page) {
    expect(await page.evaluate(() => ({ pagina: document.documentElement.scrollWidth, viewport: innerWidth })))
        .toEqual({ pagina: page.viewportSize()!.width, viewport: page.viewportSize()!.width });
}

for (const caso of [
    { width: 1440, height: 900, tema: 'claro' },
    { width: 390, height: 844, tema: 'oscuro' },
    { width: 320, height: 844, tema: 'claro' },
]) {
    test(`Angular → Express → SQL ${caso.width} ${caso.tema}`, async ({ page, context, request }, testInfo) => {
        validarEntorno();
        await page.setViewportSize(caso);
        await control(request, { reset: true });
        // Creo datos previos mediante el endpoint real, no insertando respuestas en el navegador.
        const inicial = await request.post(`${api}/api/scraping/linkedin`, { headers: cabeceras, data: { maxResultados: 1 } });
        expect(inicial.status()).toBe(200);
        const antes = await evidencia(request);
        expect(antes.ofertas).toHaveLength(1);

        const externas: string[] = [];
        const erroresPagina: string[] = [];
        const erroresConsola: { texto: string; url: string }[] = [];
        const fallosRed: string[] = [];
        const http: { ruta: string; estado: number }[] = [];
        const posts: string[] = [];
        let liberarPost: (() => void) | undefined;
        let esperaPost: Promise<void> | undefined;
        await context.route('**/*', async ruta => {
            const destino = new URL(ruta.request().url());
            if (destino.origin !== 'http://127.0.0.1:4357') {
                externas.push(destino.href);
                return ruta.abort('blockedbyclient');
            }
            if (destino.pathname === '/api/scraping/linkedin' && ruta.request().method() === 'POST' && esperaPost) {
                await esperaPost;
            }
            return ruta.continue();
        });
        page.on('pageerror', error => erroresPagina.push(error.message));
        page.on('console', mensaje => {
            if (mensaje.type() === 'error') erroresConsola.push({ texto: mensaje.text(), url: mensaje.location().url ?? '' });
        });
        page.on('requestfailed', solicitud => fallosRed.push(`${solicitud.method()} ${solicitud.url()} ${solicitud.failure()?.errorText}`));
        page.on('response', respuesta => {
            if (respuesta.status() >= 400) http.push({ ruta: new URL(respuesta.url()).pathname, estado: respuesta.status() });
        });
        page.on('request', solicitud => {
            if (solicitud.method() === 'POST' && new URL(solicitud.url()).pathname.startsWith('/api/')) {
                posts.push(new URL(solicitud.url()).pathname);
                expect(solicitud.headers()['authorization']).toBe(`Bearer ${TOKEN}`);
            }
        });
        await page.goto(`/?tema=${caso.tema}`);
        const comprobarTotal = async (total: number) => {
            if (caso.width === 1440) {
                await expect(page.getByRole('status', { name: 'Total general', exact: true })).toHaveText(String(total));
            } else {
                await expect(page.getByText(`Total general ${total}`, { exact: true })).toBeVisible();
            }
        };
        await expect(page.getByRole('heading', { name: 'Mesa de revisión', exact: true })).toBeVisible();
        await comprobarTotal(1);
        await esperarSincronizadoMesa(page);
        await expect(page.locator('html')).toHaveClass(caso.tema === 'oscuro' ? /dark/ : /^$/);
        const diagnosticos = await abrirPanelMesa(page, 'Diagnósticos');
        const dialogoCiclo = page.getByRole('dialog', { name: 'Realizar ciclo completo', exact: true });
        const configuracionEfectiva = diagnosticos.getByLabel('Configuración efectiva de búsquedas', { exact: true });
        await configuracionEfectiva.getByText('Configuración efectiva de búsquedas', { exact: true }).click();
        const previa = page.waitForResponse('**/api/scraping/previsualizacion');
        await configuracionEfectiva.getByRole('button', { name: 'Actualizar configuración guardada' }).click();
        const configuracion = await previa;
        expect(configuracion.status()).toBe(200);
        const resumen = (await configuracion.json()).datos.plataformas.find((fuente: { plataforma: string }) => fuente.plataforma === 'linkedin');
        expect(resumen).toMatchObject({ terminos: ['desarrollo junior'], origen: { terminos: 'preferencias' } });
        await configuracionEfectiva.getByText('Configuración guardada actual', { exact: true }).click();
        await expect(configuracionEfectiva.getByText(/Términos: desarrollo junior/).first()).toBeVisible();
        await sinDesborde(page);
        await configuracionEfectiva.getByText('Configuración efectiva de búsquedas', { exact: true }).click();
        await page.keyboard.press('Escape');
        await expect(diagnosticos).toBeHidden();

        const extraccion = await abrirPanelMesa(page, 'Extraer ofertas');
        await extraccion.locator('input[type="checkbox"][value="linkedin"]').check();
        const buscar = extraccion.getByRole('button', { name: 'Confirmar extracción', exact: true });
        const ciclo = dialogoCiclo.getByRole('button', { name: 'Confirmar ciclo completo', exact: true });
        const carga = page.getByRole('dialog', { name: 'Carga en progreso', exact: true });
        // Retengo sólo el envío, nunca fabrico la respuesta HTTP: compruebo carga y exclusión mutua.
        esperaPost = new Promise(resolve => { liberarPost = resolve; });
        const busqueda = page.waitForResponse(respuesta => new URL(respuesta.url()).pathname === '/api/scraping/linkedin');
        try {
            await buscar.click();
            await expect(extraccion).toBeHidden();
            await expect(carga).toBeVisible();
            await expect(carga).toHaveAttribute('aria-modal', 'true');
            await expect(buscar).toBeHidden();
            await expect(ciclo).toBeHidden();
            expect(posts).toEqual(['/api/scraping/linkedin']);
        } finally {
            liberarPost!();
            esperaPost = undefined;
        }
        expect((await busqueda).status()).toBe(200);
        await expect(carga).toBeHidden();
        await comprobarTotal(2);
        const despues = await evidencia(request);
        await testInfo.attach('SQL-despues-de-buscar', { body: JSON.stringify(despues, null, 4), contentType: 'application/json' });
        expect(despues.ofertas).toHaveLength(2);
        expect(despues.ofertas[0]).toMatchObject({ id: antes.ofertas[0].id, fecha_extraccion: antes.ofertas[0].fecha_extraccion });
        expect(despues.historial).toHaveLength(2);
        expect(despues.historial.every((fila: { estado: string; fin: string }) => fila.estado === 'completada' && fila.fin)).toBe(true);
        const actor = despues.llamadas.find((llamada: { tipo: string }) => llamada.tipo === 'actor');
        expect(new URL(actor.input.urls[0]).searchParams.get('keywords')).toBe('desarrollo junior');

        const lista = await request.get(`${api}/api/ofertas`, { headers: cabeceras });
        expect(lista.status()).toBe(200);
        expect((await lista.json()).datos.map((fila: { id: number }) => fila.id).sort())
            .toEqual(despues.ofertas.map((fila: { id: number }) => fila.id).sort());
        const filtros = await abrirFiltrosMesa(page);
        await filtros.getByRole('button', { name: /^Sin evaluar\b/ }).click();
        await cerrarFiltrosMesa(page);
        const plataforma = page.getByRole('combobox', { name: 'Filtrar por plataforma', exact: true });
        await plataforma.click();
        await page.getByRole('option', { name: 'LinkedIn', exact: true }).click();
        await expect(plataforma).toContainText('LinkedIn');
        const ofertasVisibles = page.getByRole('button', { name: /^Ver detalle de / });
        await expect(ofertasVisibles).toHaveCount(2);
        await ofertasVisibles.first().click();
        const detalle = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /^Desarrollo junior sintético \d+$/ }) });
        await expect(detalle).toHaveCount(1);
        await expect(detalle).toBeVisible();
        await expect(detalle).toContainText('Desarrollo junior sintético');
        await sinDesborde(page);
        await page.screenshot({ path: testInfo.outputPath('detalle.png'), fullPage: true });
        await page.keyboard.press('Escape');
        await expect(detalle).toBeHidden();
        const historial = diagnosticos.getByLabel('Resultados e historial', { exact: true });
        await abrirPanelMesa(page, 'Diagnósticos');
        await historial.getByText('Resultados e historial', { exact: true }).click();
        await expect(historial.locator('summary').filter({ hasText: /^individual ·/ })).toHaveCount(2);
        await page.keyboard.press('Escape');
        await expect(diagnosticos).toBeHidden();

        // Un trigger PostgreSQL real impide iniciar el historial: Express responde 503, no 502 de proveedor.
        await control(request, { fallo: 'historial_inicio' });
        await abrirPanelMesa(page, 'Extraer ofertas');
        await extraccion.locator('input[type="checkbox"][value="linkedin"]').check();
        const error503 = page.waitForResponse(respuesta => new URL(respuesta.url()).pathname === '/api/scraping/linkedin');
        await buscar.click();
        const fallo = await error503;
        expect(fallo.status()).toBe(503);
        expect((await fallo.json()).exito).toBe(false);
        await expect(carga).toBeHidden();
        const aviso503 = page.getByRole('alert').filter({ hasText: 'Error en LinkedIn' }).first();
        await expect(aviso503).toBeVisible();
        await expect(aviso503).toContainText('Error en LinkedIn');
        await expect(aviso503).toContainText('No pude iniciar el historial de la ejecución.');
        const limitesAviso = await aviso503.evaluate(elemento => {
            const { left, right, width } = elemento.getBoundingClientRect();
            return { left, right, width, viewport: innerWidth };
        });
        await testInfo.attach('geometria-error503', { body: JSON.stringify(limitesAviso, null, 4), contentType: 'application/json' });
        await page.screenshot({ path: testInfo.outputPath('error503.png'), fullPage: true });
        await testInfo.attach('error503.png', { path: testInfo.outputPath('error503.png'), contentType: 'image/png' });
        expect(limitesAviso.left).toBeGreaterThanOrEqual(0);
        expect(limitesAviso.right).toBeLessThanOrEqual(limitesAviso.viewport);
        if (caso.width === 1440) expect(limitesAviso.width).toBe(400);
        const rechazada = await evidencia(request);
        expect(rechazada.ofertas).toEqual(despues.ofertas);
        expect(rechazada.historial).toEqual(despues.historial);
        expect(rechazada.llamadas).toEqual(despues.llamadas);
        await comprobarTotal(2);
        await control(request, { fallo: 'ninguno' });
        await abrirPanelMesa(page, 'Extraer ofertas');
        await extraccion.locator('input[type="checkbox"][value="linkedin"]').check();
        await expect(buscar).toBeEnabled();
        const recuperacion = page.waitForResponse(respuesta => new URL(respuesta.url()).pathname === '/api/scraping/linkedin');
        const syncRecuperacion = page.waitForResponse('**/api/ofertas/sincronizacion?*');
        await buscar.click();
        expect((await recuperacion).status()).toBe(200);
        const sincronizada = await syncRecuperacion;
        expect(sincronizada.status()).toBe(200);
        expect((await sincronizada.json()).completada).toBe(true);
        await expect(page.getByText('Sincronizando ofertas:', { exact: false })).toBeHidden();
        await esperarSincronizadoMesa(page);
        await abrirPanelMesa(page, 'Extraer ofertas');
        await extraccion.locator('input[type="checkbox"][value="linkedin"]').check();
        await expect(buscar).toBeEnabled();
        await page.keyboard.press('Escape');
        await expect(extraccion).toBeHidden();
        expect((await evidencia(request)).ofertas).toHaveLength(2);

        // Reproduzco un fallo de lectura real, limitado al esquema SQL efímero del runner.
        const esquema = despues.esquema.nombre;
        validarEntorno();
        const pool = new Pool({ ssl: false, connectionTimeoutMillis: 3000, options: `-c search_path=${esquema}` });
        try {
            const identidad = (await pool.query('SELECT current_database() AS base, current_user AS usuario, current_schema() AS esquema, version() AS version')).rows[0];
            expect(identidad).toMatchObject({ base: 'busca_empleos_issue57_test', usuario: 'busca_empleos_test', esquema });
            expect(identidad.version).toMatch(/^PostgreSQL 15\./);
            validarEntorno();
            await pool.query('ALTER TABLE ofertas RENAME COLUMN fecha_ultima_extraccion TO issue57_fecha_retenida');
            try {
                const syncFallida = page.waitForResponse('**/api/ofertas/sincronizacion?*');
                const fallbackFallido = page.waitForResponse(respuesta => new URL(respuesta.url()).pathname === '/api/ofertas');
                await page.getByRole('button', { name: 'Actualizar listado integrado', exact: true }).click();
                expect((await syncFallida).status()).toBe(500);
                expect((await fallbackFallido).status()).toBe(500);
                const avisoSync = page.getByRole('alert').filter({ hasText: 'Estado de sincronización: fallida.' });
                await expect(avisoSync).toBeVisible();
                await expect(avisoSync).toContainText('No pude actualizar las ofertas. Conservo los datos anteriores; no están confirmados como actualizados. Volvé a intentar.');
                await comprobarTotal(2);
                await expect(ofertasVisibles).toHaveCount(2);
            } finally {
                validarEntorno();
                await pool.query('ALTER TABLE ofertas RENAME COLUMN issue57_fecha_retenida TO fecha_ultima_extraccion');
            }
        } finally { await pool.end(); }
        const syncRestaurada = page.waitForResponse('**/api/ofertas/sincronizacion?*');
        await page.getByRole('button', { name: 'Actualizar listado integrado', exact: true }).click();
        expect((await syncRestaurada).status()).toBe(200);
        await esperarSincronizadoMesa(page);
        await comprobarTotal(2);

        await control(request, { escenario: 'parcial' });
        await abrirPanelMesa(page, 'Realizar ciclo completo');
        await dialogoCiclo.getByRole('button', { name: 'Seleccionar todas', exact: true }).click();
        await expect(ciclo).toBeEnabled();
        const cargaCiclo = page.getByRole('dialog', { name: 'Ciclo completo en progreso', exact: true });
        const aceptado = page.waitForResponse('**/api/automatizacion/ejecutar');
        const terminal = page.waitForResponse(async respuesta => {
            if (new URL(respuesta.url()).pathname !== '/api/automatizacion/progreso' || respuesta.status() !== 200) return false;
            const datos = (await respuesta.json()).datos;
            return datos.activo === false && datos.porcentaje === 100;
        });
        await ciclo.click();
        expect((await aceptado).status()).toBe(202);
        await expect(dialogoCiclo).toBeHidden();
        await expect(cargaCiclo).toBeVisible();
        await expect(cargaCiclo).toHaveAttribute('aria-modal', 'true');
        await expect(ciclo).toBeHidden();
        const progreso = (await (await terminal).json()).datos;
        expect(progreso.pasos.find((paso: { nombre: string }) => paso.nombre === 'google_jobs')).toBeUndefined();
        await expect(cargaCiclo).toBeHidden();
        const lateral = await abrirLateralMesa(page);
        await expect(lateral.getByRole('alert').filter({ hasText: 'Una búsqueda requiere atención.' })).toBeVisible();
        await abrirPanelMesa(page, 'Diagnósticos');
        const estadoOperativo = diagnosticos.getByLabel('Estado operativo de búsquedas', { exact: true });
        await expect(estadoOperativo.getByRole('alert').filter({ hasText: /Indeed · Ciclo.*: Error/ }).first()).toBeVisible();
        if ((await estadoOperativo.getAttribute('open')) === null) {
            await estadoOperativo.getByText('Estado operativo', { exact: true }).click();
        }
        await expect(estadoOperativo.getByText('Último ciclo: Parcial ·', { exact: false })).toBeVisible();
        const estado = await request.get(`${api}/api/automatizacion/estado`, { headers: cabeceras });
        expect(estado.status()).toBe(200);
        const resultado = (await estado.json()).datos.ultimoResultado;
        expect(resultado).toMatchObject({ exito: false, estado: 'parcial' });
        expect(resultado.fuentes.find((fuente: { plataforma: string }) => fuente.plataforma === 'linkedin').estado).toBe('completada');
        expect(resultado.fuentes.find((fuente: { plataforma: string }) => fuente.plataforma === 'indeed').estado).toBe('error');
        expect(resultado.fuentes.find((fuente: { plataforma: string }) => fuente.plataforma === 'google_jobs')).toBeUndefined();
        const durables = await evidencia(request);
        await testInfo.attach('SQL-ciclo-terminal', { body: JSON.stringify(durables, null, 4), contentType: 'application/json' });
        expect(durables.ofertas).toHaveLength(2);
        expect(durables.historial.at(-1)).toMatchObject({ tipo: 'ciclo_manual', estado: 'parcial', fin: expect.any(String) });
        await historial.getByText('Resultados e historial', { exact: true }).click();
        await expect(historial.locator('summary').filter({ hasText: /^ciclo_manual ·.*Parcial/ })).toHaveCount(1);
        await sinDesborde(page);
        await page.screenshot({ path: testInfo.outputPath('ciclo-parcial.png'), fullPage: true });
        await page.keyboard.press('Escape');
        await expect(diagnosticos).toBeHidden();

        await control(request, { escenario: 'vacio' });
        await abrirPanelMesa(page, 'Realizar ciclo completo');
        await dialogoCiclo.getByRole('button', { name: 'Seleccionar todas', exact: true }).click();
        await expect(ciclo).toBeEnabled();
        const segundo202 = page.waitForResponse('**/api/automatizacion/ejecutar');
        await ciclo.click();
        expect((await segundo202).status()).toBe(202);
        await expect(cargaCiclo).toBeHidden({ timeout: 15000 });
        await abrirPanelMesa(page, 'Diagnósticos');
        await expect(estadoOperativo.getByText('Último ciclo: Sin resultados ·', { exact: false })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(diagnosticos).toBeHidden();
        const final = await evidencia(request);
        expect(final.ofertas).toHaveLength(2);
        expect(final.historial.at(-1)).toMatchObject({ tipo: 'ciclo_manual', estado: 'sin_resultados', fin: expect.any(String) });
        expect(final.historial).toHaveLength(5);
        expect(posts).toEqual(['/api/scraping/linkedin', '/api/scraping/linkedin', '/api/scraping/linkedin',
            '/api/automatizacion/ejecutar', '/api/automatizacion/ejecutar']);
        expect(http).toEqual([
            { ruta: '/api/scraping/linkedin', estado: 503 },
            { ruta: '/api/ofertas/sincronizacion', estado: 500 },
            { ruta: '/api/ofertas', estado: 500 },
        ]);
        expect(erroresPagina).toEqual([]);
        expect(fallosRed).toEqual([]);
        expect(externas).toEqual([]);
        // Exijo los tres fallos HTTP inyectados y los dos diagnósticos exactos del fallback Angular.
        expect(erroresConsola).toEqual([
            { texto: 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)', url: 'http://127.0.0.1:4357/api/scraping/linkedin' },
            { texto: 'Failed to load resource: the server responded with a status of 500 (Internal Server Error)', url: 'http://127.0.0.1:4357/api/ofertas/sincronizacion?limite=500' },
            { texto: 'Error al sincronizar dashboard: HttpErrorResponse', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:4357\/[^/?]+\.js$/) },
            { texto: 'Failed to load resource: the server responded with a status of 500 (Internal Server Error)', url: 'http://127.0.0.1:4357/api/ofertas' },
            { texto: 'Error al cargar dashboard: HttpErrorResponse', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:4357\/[^/?]+\.js$/) },
        ]);
        await sinDesborde(page);
        await page.screenshot({ path: testInfo.outputPath('dashboard-recuperado.png'), fullPage: true });
        await testInfo.attach('SQL-y-fronteras', { body: JSON.stringify({ antes, despues, final, http, externas }, null, 4), contentType: 'application/json' });
        for (const nombre of ['detalle.png', 'ciclo-parcial.png', 'dashboard-recuperado.png']) {
            await testInfo.attach(nombre, { path: testInfo.outputPath(nombre), contentType: 'image/png' });
        }
    });
}
