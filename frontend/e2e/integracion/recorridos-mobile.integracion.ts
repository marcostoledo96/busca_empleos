import { test, expect, APIRequestContext, Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { abrirFiltrosMesa, abrirLateralMesa, abrirPanelMesa, cerrarFiltrosMesa, esperarSincronizadoMesa } from '../mesa-interacciones';

const requerir = createRequire(`${process.cwd()}/../backend/package.json`);
const { validarEntorno, TOKEN } = requerir('./tests/helpers/issue-57-entorno');
const api = 'http://127.0.0.1:3057';
const headers = { Authorization: `Bearer ${TOKEN}` };
const titulo = 'Desarrollo junior sintético 1';
const dialogo = (page: Page, nombre = titulo) => page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: nombre, exact: true }) });
const nota = (page: Page) => dialogo(page).getByLabel('Nota de seguimiento', { exact: true });
const guardar = (page: Page) => dialogo(page).getByRole('button', { name: 'Guardar seguimiento', exact: true });
const vista = (page: Page) => page.locator('.vista-desktop:visible, .vista-mobile:visible');
const barra = (page: Page) => page.getByRole('toolbar', { name: 'Acciones masivas sobre ofertas seleccionadas' });
const seleccionReevaluable = (page: Page) => page.getByRole('region', { name: 'Volver a evaluar ofertas seleccionadas', exact: true });
const confirmacionReevaluacion = (page: Page) => page.getByRole('dialog', { name: 'Confirmar reevaluación', exact: true });

async function control(request: APIRequestContext, data: object) {
    const respuesta = await request.post(`${api}/__issue57/control`, { headers, data });
    expect(respuesta.status()).toBe(200);
    expect(await respuesta.json()).toEqual({ exito: true });
}
async function evidencia(request: APIRequestContext) {
    const respuesta = await request.get(`${api}/__issue57/evidencia`, { headers });
    expect(respuesta.status()).toBe(200);
    const datos = await respuesta.json();
    expect(datos.esquema.base).toBe('busca_empleos_issue57_test');
    expect(datos.esquema.nombre).toMatch(/^issue57_\d+_\d+$/);
    expect(datos.inesperadas).toEqual([]);
    expect(datos.cron.every((fila: { activo: boolean }) => fila.activo === false)).toBe(true);
    return datos;
}
async function elegirFiltro(page: Page, nombre: string | RegExp) {
    const filtros = await abrirFiltrosMesa(page);
    const filtro = filtros.getByRole('button', { name: nombre, exact: true });
    if (await filtro.getAttribute('aria-pressed') !== 'true') await filtro.click();
    await expect(filtro).toHaveAttribute('aria-pressed', 'true');
    await cerrarFiltrosMesa(page);
}
async function elegirAmbito(page: Page, nombre: 'Ofertas' | 'Mis postulaciones') {
    const ambito = page.getByRole('group', { name: 'Ámbito de seguimiento', exact: true })
        .getByRole('button', { name: new RegExp(`^${nombre} \\d+$`) });
    await ambito.click();
    await expect(ambito).toHaveAttribute('aria-pressed', 'true');
}
async function abrirDetalle(page: Page, nombre = titulo) {
    const disparador = vista(page).getByRole('button', { name: `Ver detalle de ${nombre}`, exact: true });
    await disparador.click();
    await expect(dialogo(page, nombre)).toBeVisible();
    return disparador;
}
async function abrir(page: Page, filtro = 'Sin evaluar') {
    await elegirFiltro(page, new RegExp(`^${filtro} \\d+$`));
    return abrirDetalle(page);
}
async function seleccionarDestino(page: Page) {
    await barra(page).getByRole('combobox').click();
    await page.getByRole('option', { name: 'CV enviado', exact: true }).click();
}
async function sinDesborde(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
async function esperarEvaluacion(request: APIRequestContext) {
    await expect.poll(async () => {
        const respuesta = await request.get(`${api}/api/evaluacion/progreso`, { headers });
        expect(respuesta.status()).toBe(200);
        return (await respuesta.json()).datos.activo;
    }).toBe(false);
}
async function refrescar(page: Page) {
    const lectura = page.waitForResponse('**/api/ofertas/sincronizacion?*');
    await page.getByRole('button', { name: 'Actualizar listado integrado', exact: true }).click();
    expect((await lectura).status()).toBe(200);
    await esperarSincronizadoMesa(page);
}

test.beforeEach(async ({ context, request }) => {
    validarEntorno();
    await control(request, { reset: true });
    const inicial = await request.post(`${api}/api/scraping/linkedin`, { headers, data: { maxResultados: 2 } });
    expect(inicial.status()).toBe(200);
    await context.route('**/*', async ruta => {
        const destino = new URL(ruta.request().url());
        if (destino.origin === 'http://127.0.0.1:4357') return ruta.continue();
        await ruta.abort('blockedbyclient');
        throw new Error(`Red inesperada bloqueada: ${destino.origin}${destino.pathname}`);
    });
});

for (const caso of [{ width: 360, height: 800, tema: 'claro' },
    { width: 412, height: 915, tema: 'oscuro' }, { width: 768, height: 900, tema: 'claro' }]) {
    test(`A rutas y sesión SDK sintética ${caso.width} ${caso.tema}`, async ({ page, request }, info) => {
        await page.setViewportSize(caso);
        await page.addInitScript(() => {
            if (!sessionStorage.getItem('issue60-sesion')) sessionStorage.setItem('issue60-sesion', 'cerrada');
        });
        const antes = await evidencia(request);
        for (const ruta of ['/', '/preferencias', '/cv']) {
            await page.goto(`${ruta}?tema=${caso.tema}`);
            await expect(page).toHaveURL(/\/login$/);
            await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
        }
        await page.evaluate(() => sessionStorage.setItem('issue60-popup', 'error'));
        const login = page.getByRole('button', { name: 'Continuar con Google' });
        await login.click();
        await expect(page.getByRole('alert')).toHaveText('No pude iniciar sesión con Google. Volvé a intentarlo.');
        await expect(login).toBeEnabled();
        await page.evaluate(() => sessionStorage.removeItem('issue60-popup'));
        await login.click();
        await expect(page).toHaveURL('http://127.0.0.1:4357/');
        await expect(page.getByRole('heading', { name: 'Mesa de revisión', exact: true })).toBeVisible();
        const menu = page.getByRole('button', { name: 'Abrir menú de navegación', exact: true });
        const navegacion = await abrirLateralMesa(page);
        await expect(navegacion).toBeVisible();
        const dashboard = navegacion.getByRole('link', { name: 'DASHBOARD', exact: true });
        const preferencias = navegacion.getByRole('link', { name: 'PREFERENCIAS', exact: true });
        const cerrar = navegacion.getByRole('button', { name: 'Cerrar menú de navegación', exact: true });
        const ultimaAccion = navegacion.getByRole('button', { name: 'Cerrar sesión', exact: true });
        await expect(dashboard).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(cerrar).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(ultimaAccion).toBeFocused();
        for (const siguiente of [cerrar, dashboard, preferencias]) {
            await page.keyboard.press('Tab');
            await expect(siguiente).toBeFocused();
        }
        await page.keyboard.press('Escape');
        await expect(navegacion).toBeHidden();
        await expect(menu).toBeFocused();
        await abrirLateralMesa(page);
        await preferencias.click();
        await expect(page).toHaveURL(/\/preferencias$/);
        await page.getByRole('link', { name: 'Preparar CV imprimible con los datos guardados' }).click();
        await expect(page).toHaveURL(/\/cv$/);
        await page.reload();
        await expect(page).toHaveURL(/\/cv$/);
        await page.goBack();
        await expect(page).toHaveURL(/\/preferencias$/);
        const lateralTrasVolver = await abrirLateralMesa(page);
        await expect(lateralTrasVolver).toBeVisible();
        await lateralTrasVolver.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
        await expect(page).toHaveURL(/\/login$/);
        await page.goBack();
        await expect(page).toHaveURL(/\/login$/);
        await sinDesborde(page);
        await page.screenshot({ path: info.outputPath('login.png'), fullPage: true });
        expect(await evidencia(request)).toEqual(antes);
    });
}

test('A token rechazado 401 redirige a login con aviso, 403 mantiene vista con error y conserva SQL', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const antes = await evidencia(request);

    // HTTP 401 (token vencido): redirige una sola vez a /login?motivo=sesion-expirada y muestra alerta clara sin tocar SQL.
    // Espero cualquier endpoint protegido /api/ con 401 porque el primero en responder redirige y desmonta el Dashboard
    // antes de que sincronizarOfertas() termine su limpieza async de IndexedDB.
    await page.goto('/login');
    await page.evaluate(() => sessionStorage.setItem('issue60-token', 'issue57-vencido'));
    const rechazo401 = page.waitForResponse(respuesta =>
        new URL(respuesta.url()).pathname.startsWith('/api/') && respuesta.status() === 401
    );
    await page.goto('/');
    expect((await rechazo401).status()).toBe(401);
    await expect(page).toHaveURL(/\/login\?motivo=sesion-expirada$/);
    await expect(page.getByRole('alert')).toContainText('sesión expiró');
    expect(await evidencia(request)).toEqual(antes);

    // HTTP 403 (identidad ajena): no redirige a login; mantiene el dashboard con el error original y botón REINTENTAR.
    await page.goto('/login');
    await page.evaluate(() => sessionStorage.setItem('issue60-token', 'issue57-identidad-ajena'));
    const rechazo403 = page.waitForResponse(respuesta => new URL(respuesta.url()).pathname === '/api/ofertas/sincronizacion');
    await page.goto('/');
    expect((await rechazo403).status()).toBe(403);
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByText('Estado de sincronización: fallida.', { exact: false })).toBeVisible();
    await expect(page.getByText('No pude cargar las ofertas guardadas.', { exact: false })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Estado de sincronización: fallida.' }))
        .toContainText('Acceso denegado. Este sistema es de uso personal.');
    const reintentar = page.getByRole('button', { name: 'REINTENTAR', exact: true });
    await expect(reintentar).toBeEnabled();
    const segundoRechazo = page.waitForResponse(respuesta => new URL(respuesta.url()).pathname === '/api/ofertas/sincronizacion');
    await reintentar.click();
    expect((await segundoRechazo).status()).toBe(403);
    await expect(page.getByRole('alert').filter({ hasText: 'Estado de sincronización: fallida.' }))
        .toContainText('Acceso denegado. Este sistema es de uso personal.');
    expect(await evidencia(request)).toEqual(antes);

    // Sesión ausente: vuelve a /login.
    await page.evaluate(() => { sessionStorage.removeItem('issue60-token'); sessionStorage.setItem('issue60-sesion', 'cerrada'); });
    await page.reload();
    await expect(page).toHaveURL(/\/login$/);
});

test('D estado, fecha y nota sobreviven recarga y segunda revisión con lectura PostgreSQL', async ({ page, request }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?tema=oscuro');
    await abrir(page);
    const antes = await evidencia(request);
    await expect(dialogo(page).getByRole('link', { name: 'Abrir oferta en página original' })).toBeFocused();
    const selectorEstado = dialogo(page).getByRole('combobox', { name: 'Estado manual actual' });
    await selectorEstado.focus();
    await selectorEstado.press('Space');
    await expect(page.getByRole('option', { name: 'CV enviado', exact: true })).toBeVisible();
    const estado = page.waitForResponse('**/api/ofertas/*/postulacion');
    await page.getByRole('option', { name: 'CV enviado', exact: true }).click();
    expect((await estado).status()).toBe(200);
    await expect(dialogo(page)).toBeHidden();
    await elegirAmbito(page, 'Mis postulaciones');
    await abrirDetalle(page);
    await dialogo(page).getByLabel('Fecha de envío, si se conoce').fill('2026-01-15');
    await nota(page).fill('Nota sintética larga. '.repeat(60));
    const envio = page.waitForResponse('**/api/ofertas/*/seguimiento');
    await guardar(page).click();
    expect((await envio).status()).toBe(200);
    await expect(dialogo(page).getByText('Seguimiento guardado.', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.reload();
    await elegirAmbito(page, 'Mis postulaciones');
    await abrirDetalle(page);
    await expect(dialogo(page).getByRole('combobox', { name: 'Estado manual actual' })).toContainText('CV enviado');
    await expect(dialogo(page).getByLabel('Fecha de envío, si se conoce')).toHaveValue('2026-01-15');
    await expect(nota(page)).toHaveValue('Nota sintética larga. '.repeat(60));
    const primera = await evidencia(request);
    expect(primera.ofertas[0]).toMatchObject({ estado_postulacion: 'cv_enviado', fecha_postulacion: '2026-01-15', nota_postulacion: 'Nota sintética larga. '.repeat(60) });
    expect(primera.ofertas[1]).toEqual(antes.ofertas[1]);
    await nota(page).fill('Segunda revisión sintética confirmada');
    await guardar(page).click();
    await expect(dialogo(page).getByText('Seguimiento guardado.', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.reload();
    await elegirAmbito(page, 'Mis postulaciones');
    const disparador = await abrirDetalle(page);
    await expect(nota(page)).toHaveValue('Segunda revisión sintética confirmada');
    const segunda = await evidencia(request);
    expect(segunda.ofertas[0]).toMatchObject({ estado_postulacion: 'cv_enviado', fecha_postulacion: '2026-01-15', nota_postulacion: 'Segunda revisión sintética confirmada' });
    expect(segunda.ofertas[1]).toEqual(antes.ofertas[1]);
    expect(segunda.llamadas).toEqual(antes.llamadas);
    await sinDesborde(page);
    await page.screenshot({ path: info.outputPath('seguimiento-390-oscuro.png'), fullPage: true });
    await page.keyboard.press('Escape');
    await expect(disparador).toBeFocused();
    await info.attach('SQL-seguimiento-dos-revisiones', { body: JSON.stringify({ primera, segunda }, null, 4), contentType: 'application/json' });
});

test('D fallo SQL, 400, respuesta tardía y doble envío conservan borrador y permiten reintento', async ({ page, request }, info) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto('/?tema=claro');
    await abrir(page);
    const antes = await evidencia(request);
    await control(request, { fallo: 'persistencia' });
    await nota(page).fill('Borrador sintético recuperable');
    const fallo = page.waitForResponse('**/api/ofertas/*/seguimiento');
    await guardar(page).click();
    expect((await fallo).status()).toBe(500);
    await expect(dialogo(page).getByRole('alert')).toContainText('Conservé el borrador');
    await expect(guardar(page)).toBeEnabled();
    expect((await evidencia(request)).ofertas).toEqual(antes.ofertas);
    await control(request, { fallo: 'ninguno' });
    const invalidacion = await request.patch(`${api}/api/ofertas/${antes.ofertas[0].id}/seguimiento`, {
        headers, data: { fecha_postulacion: '2026-02-30', nota_postulacion: 'No debo escribir' },
    });
    expect(invalidacion.status()).toBe(400);
    expect(await invalidacion.json()).toEqual({ exito: false, error: 'fecha_postulacion debe ser una fecha real YYYY-MM-DD o null.' });
    expect((await evidencia(request)).ofertas).toEqual(antes.ofertas);
    let liberar!: () => void;
    const retenida = new Promise<void>(resolve => { liberar = resolve; });
    let envios = 0;
    await page.route('**/api/ofertas/*/seguimiento', async ruta => { envios++; await retenida; await ruta.continue(); });
    await guardar(page).dblclick();
    await expect(guardar(page)).toBeDisabled();
    await expect(dialogo(page).getByText('Guardando seguimiento…', { exact: true })).toBeVisible();
    await nota(page).fill('Edición posterior a la solicitud');
    await page.keyboard.press('Escape');
    await elegirAmbito(page, 'Mis postulaciones');
    await elegirAmbito(page, 'Ofertas');
    await abrir(page);
    await expect(nota(page)).toHaveValue('Edición posterior a la solicitud');
    const confirmada = page.waitForResponse('**/api/ofertas/*/seguimiento');
    liberar();
    expect((await confirmada).status()).toBe(200);
    await expect(guardar(page)).toBeEnabled();
    expect(envios).toBe(1);
    await expect(nota(page)).toHaveValue('Edición posterior a la solicitud');
    await expect(dialogo(page).getByText('Seguimiento guardado.', { exact: true })).toBeHidden();
    expect((await evidencia(request)).ofertas[0].nota_postulacion).toBe('Borrador sintético recuperable');
    await guardar(page).click();
    await expect(dialogo(page).getByText('Seguimiento guardado.', { exact: true })).toBeVisible();
    expect(envios).toBe(2);
    const final = await evidencia(request);
    expect(final.ofertas[0].nota_postulacion).toBe('Edición posterior a la solicitud');
    expect(final.ofertas[1]).toEqual(antes.ofertas[1]);
    await info.attach('SQL-reintento-y-versiones', { body: JSON.stringify(final, null, 4), contentType: 'application/json' });
});

test('D bulk SQL parcial concilia y reintenta sólo IDs válidos; página conserva y filtro revalida selección', async ({ page, request }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await control(request, { escenario: 'volumen', reset: true });
    expect((await request.post(`${api}/api/scraping/linkedin`, { headers, data: { maxResultados: 25 } })).status()).toBe(200);
    const antes = await evidencia(request);
    expect(antes.ofertas).toHaveLength(25);
    const escrituras: number[][] = [];
    page.on('request', solicitud => {
        if (new URL(solicitud.url()).pathname === '/api/ofertas/bulk/postulacion') escrituras.push(solicitud.postDataJSON().ids);
    });
    await page.goto('/?tema=claro');
    await elegirFiltro(page, 'Sin evaluar 25');
    const seleccion = vista(page).getByRole('checkbox', { name: 'Seleccionar ofertas de esta página', exact: true });
    await seleccion.check();
    const conteo = seleccionReevaluable(page);
    await expect(conteo.getByText(/^20 ofertas seleccionadas\./)).toBeVisible();
    await vista(page).locator('.p-paginator-next').click();
    await expect(barra(page)).toBeHidden();
    await expect(conteo.getByText(/^20 ofertas seleccionadas\./)).toBeVisible();
    await seleccion.check();
    await expect(conteo.getByText(/^25 ofertas seleccionadas\./)).toBeVisible();
    const buscador = page.getByRole('search', { name: 'Buscar y filtrar ofertas', exact: true }).getByRole('textbox');
    await buscador.fill('sintético 1');
    await expect(barra(page)).toBeVisible();
    await expect(conteo.getByText(/^11 ofertas seleccionadas\./)).toBeVisible();
    await expect(page.locator('.seleccion-filtrada-aviso')).toContainText('Se excluyeron 14 ofertas');
    await page.locator('.mesa-seleccion, .seleccion-filtrada-barra').getByRole('button', { name: /Limpiar selección|Deseleccionar todas/ }).click();
    await expect(barra(page)).toBeHidden();
    await expect(conteo).toBeHidden();
    await buscador.fill('');
    await expect(vista(page).locator('.p-datatable-tbody > tr')).toHaveCount(20);
    await vista(page).getByRole('button', { name: 'Ordenar por puesto', exact: true }).click();
    for (const numero of [1, 2]) await vista(page).getByRole('checkbox', { name: `Seleccionar Desarrollo junior sintético ${numero}`, exact: true }).check();
    await seleccionarDestino(page);
    await barra(page).getByRole('button', { name: 'Quitar selección de esta página' }).click();
    expect(escrituras).toEqual([]);
    expect((await evidencia(request)).ofertas).toEqual(antes.ofertas);
    for (const numero of [1, 2]) await vista(page).getByRole('checkbox', { name: `Seleccionar Desarrollo junior sintético ${numero}`, exact: true }).check();
    await seleccionarDestino(page);
    await expect(conteo.getByText(/^2 ofertas seleccionadas\./)).toBeVisible();
    for (const numero of [1, 2]) await expect(vista(page).getByRole('checkbox', { name: `Seleccionar Desarrollo junior sintético ${numero}`, exact: true })).toBeChecked();
    await control(request, { fallo: 'postulacion_parcial' });
    const primeraEscritura = page.waitForResponse('**/api/ofertas/bulk/postulacion');
    await barra(page).getByRole('button', { name: 'Aplicar acción masiva' }).click();
    expect((await primeraEscritura).status()).toBe(200);
    expect(escrituras).toEqual([[1, 2]]);
    await expect(page.getByText('Actualización parcial', { exact: true })).toBeVisible();
    await expect(conteo.getByText(/^1 oferta seleccionada\./)).toBeVisible();
    const parcial = await evidencia(request);
    expect(parcial.ofertas.filter((fila: { estado_postulacion: string }) => fila.estado_postulacion === 'cv_enviado').map((fila: { id: number }) => fila.id)).toEqual([1]);
    expect(parcial.ofertas.slice(1)).toEqual(antes.ofertas.slice(1));
    await control(request, { fallo: 'ninguno' });
    await seleccionarDestino(page);
    await barra(page).getByRole('button', { name: 'Aplicar acción masiva' }).click();
    await expect(page.getByText('Acción masiva guardada', { exact: true })).toBeVisible();
    await expect(barra(page)).toBeHidden();
    expect(escrituras).toEqual([[1, 2], [2]]);
    const final = await evidencia(request);
    expect(final.ofertas.slice(0, 2).map((fila: { estado_postulacion: string }) => fila.estado_postulacion)).toEqual(['cv_enviado', 'cv_enviado']);
    expect(final.ofertas.slice(2)).toEqual(antes.ofertas.slice(2));
    // Preservo el otro consumidor de la misma revalidación sin realizar nuevas llamadas a IA.
    await page.goto('/?reevaluar=1');
    await vista(page).getByRole('button', { name: 'Ordenar por puesto', exact: true }).click();
    for (const numero of [1, 2]) await vista(page).getByRole('checkbox', { name: `Seleccionar Desarrollo junior sintético ${numero}`, exact: true }).check();
    await page.getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
    const confirmacion = confirmacionReevaluacion(page);
    await expect(confirmacion.getByText(/^Voy a volver a evaluar 2 ofertas/)).toBeVisible();
    await expect(confirmacion.getByText('IDs elegidos: 1, 2', { exact: true })).toBeVisible();
    await confirmacion.getByRole('button', { name: 'Cancelar', exact: true }).click();
    expect(await evidencia(request)).toEqual(final);
    await info.attach('SQL-bulk-parcial-reintento', { body: JSON.stringify({ antes, parcial, final, escrituras }, null, 4), contentType: 'application/json' });
});

const testConJavaScript = test.extend<{ perfilJavaScript: void }>({
    perfilJavaScript: async ({ request }, usar) => {
        const url = `${api}/api/preferencias`;
        const anterior = await request.get(url, { headers });
        expect(anterior.status()).toBe(200);
        const { tecnologias_detalle, stack_tecnologico } = (await anterior.json()).datos;
        try {
            const guardado = await request.put(url, { headers, data: {
                tecnologias_detalle: [{ nombre: 'JavaScript', nivel: 'basico', categoria: 'lenguaje' }],
            } });
            expect(guardado.status()).toBe(200);
            expect((await guardado.json()).datos.perfil_efectivo.candidato.stack_tecnologico).toEqual(['JavaScript']);
            await usar();
        } finally {
            const restaurado = await request.put(url, { headers, data: { tecnologias_detalle } });
            expect(restaurado.status()).toBe(200);
            const datos = (await restaurado.json()).datos;
            expect(datos.tecnologias_detalle).toEqual(tecnologias_detalle);
            // El PUT de detalle recalcula el stack; la semilla puede tener un stack legado distinto.
            if (JSON.stringify(datos.stack_tecnologico) !== JSON.stringify(stack_tecnologico)) {
                const legado = await request.put(url, { headers, data: { stack_tecnologico } });
                expect(legado.status()).toBe(200);
                expect((await legado.json()).datos.stack_tecnologico).toEqual(stack_tecnologico);
            }
        }
    },
});

testConJavaScript('B/G lecturas indisponibles, proveedor 429/503 y ciclo fallido recuperan sin perder SQL', async ({ page, request, perfilJavaScript: _perfilJavaScript }, info) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await page.goto('/?tema=oscuro');
    await expect(page.getByRole('status', { name: 'Total general', exact: true })).toHaveText('2');
    const antes = await evidencia(request);
    const diagnosticos = await abrirPanelMesa(page, 'Diagnósticos');
    const estadoOperativo = diagnosticos.getByLabel('Estado operativo de búsquedas', { exact: true });
    await diagnosticos.getByText('Configuración efectiva de búsquedas', { exact: true }).click();
    await control(request, { fallo: 'previsualizacion_lectura' });
    const previa = page.waitForResponse('**/api/scraping/previsualizacion');
    await diagnosticos.getByRole('button', { name: 'Actualizar configuración guardada' }).click();
    expect((await previa).status()).toBe(503);
    await expect(estadoOperativo.getByRole('alert').filter({ hasText: 'No pude consultar la configuración de búsqueda.' })).toBeVisible();
    await expect(diagnosticos.getByRole('button', { name: 'Actualizar configuración guardada' })).toBeEnabled();
    expect((await evidencia(request)).ofertas).toEqual(antes.ofertas);
    await control(request, { fallo: 'previsualizacion_429' });
    const limite = page.waitForResponse('**/api/scraping/previsualizacion');
    await diagnosticos.getByRole('button', { name: 'Actualizar configuración guardada' }).click();
    expect((await limite).status()).toBe(429);
    await expect(diagnosticos.getByRole('button', { name: 'Actualizar configuración guardada' })).toBeEnabled();
    expect((await evidencia(request)).ofertas).toEqual(antes.ofertas);
    await control(request, { fallo: 'ninguno' });
    const previaRecuperada = page.waitForResponse('**/api/scraping/previsualizacion');
    await diagnosticos.getByRole('button', { name: 'Actualizar configuración guardada' }).click();
    expect((await previaRecuperada).status()).toBe(200);
    await expect(estadoOperativo.getByRole('alert').filter({ hasText: 'No pude consultar la configuración de búsqueda.' })).toBeHidden();
    await diagnosticos.getByText('Configuración efectiva de búsquedas', { exact: true }).click();
    await diagnosticos.getByText('Resultados e historial', { exact: true }).click();
    await expect(diagnosticos.locator('summary').filter({ hasText: /^individual ·/ })).toHaveCount(1);
    await control(request, { fallo: 'historial_lectura' });
    const historia = page.waitForResponse('**/api/automatizacion/historial*');
    await diagnosticos.getByRole('button', { name: 'Actualizar historial', exact: true }).click();
    expect((await historia).status()).toBe(503);
    await expect(estadoOperativo.getByRole('alert').filter({ hasText: 'No pude actualizar el historial.' })).toBeVisible();
    await expect(diagnosticos.locator('summary').filter({ hasText: /^individual ·/ })).toHaveCount(1);
    await expect(diagnosticos.getByRole('button', { name: 'Actualizar historial', exact: true })).toBeEnabled();
    await control(request, { fallo: 'ninguno' });
    const historiaRecuperada = page.waitForResponse('**/api/automatizacion/historial*');
    await diagnosticos.getByRole('button', { name: 'Actualizar historial', exact: true }).click();
    expect((await historiaRecuperada).status()).toBe(200);
    await expect(estadoOperativo.getByRole('alert').filter({ hasText: 'No pude actualizar el historial.' })).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(diagnosticos).toBeHidden();

    const extraccion = await abrirPanelMesa(page, 'Extraer ofertas');
    const linkedinExtraccion = extraccion.locator('input[type="checkbox"][value="linkedin"]');
    await linkedinExtraccion.check();
    const buscar = extraccion.getByRole('button', { name: 'Confirmar extracción', exact: true });
    for (const escenario of ['429', '503']) {
        await control(request, { escenario });
        const respuesta = page.waitForResponse('**/api/scraping/linkedin');
        await buscar.click();
        const resultado = await respuesta;
        // El contrato traduce el estado del proveedor a 502; no lo atribuyo al HTTP de Express.
        expect(resultado.status()).toBe(502);
        expect((await resultado.json()).datos).toMatchObject({ estado: 'error', errores: expect.arrayContaining([
            expect.objectContaining({ tipo: escenario === '429' ? 'limite_solicitudes' : 'http' }),
        ]) });
        await expect(extraccion).toBeHidden();
        await expect(page.getByRole('dialog', { name: 'Carga en progreso' })).toBeHidden();
        await expect(page.getByRole('alert').filter({ hasText: 'Error en LinkedIn' }).first()).toBeVisible();
        await abrirPanelMesa(page, 'Extraer ofertas');
        await linkedinExtraccion.check();
        await expect(buscar).toBeEnabled();
        expect((await evidencia(request)).ofertas).toEqual(antes.ofertas);
    }
    await control(request, { escenario: 'correcto' });
    const recuperada = page.waitForResponse('**/api/scraping/linkedin');
    await buscar.click();
    expect((await recuperada).status()).toBe(200);
    await expect(extraccion).toBeHidden();
    await abrirPanelMesa(page, 'Extraer ofertas');
    await linkedinExtraccion.check();
    await expect(buscar).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(extraccion).toBeHidden();
    const previoCiclo = await evidencia(request);
    await control(request, { fallo: 'historial_inicio' });
    const operaciones = await abrirPanelMesa(page, 'Realizar ciclo completo');
    await operaciones.getByRole('button', { name: 'Seleccionar todas', exact: true }).click();
    const ciclo = operaciones.getByRole('button', { name: 'Confirmar ciclo completo', exact: true });
    const inicio = page.waitForResponse('**/api/automatizacion/ejecutar');
    await ciclo.click();
    expect((await inicio).status()).toBe(202);
    await expect(operaciones).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Ciclo completo en progreso' })).toBeHidden();
    const lateral = await abrirLateralMesa(page);
    await expect(lateral.getByRole('alert').filter({ hasText: 'No pude confirmar el historial de búsquedas.' })).toBeVisible();
    await abrirPanelMesa(page, 'Diagnósticos');
    await expect(estadoOperativo.getByText('Último ciclo: Error ·', { exact: false })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(diagnosticos).toBeHidden();
    await abrirPanelMesa(page, 'Realizar ciclo completo');
    await operaciones.getByRole('button', { name: 'Seleccionar todas', exact: true }).click();
    await expect(ciclo).toBeEnabled();
    expect((await evidencia(request)).ofertas).toEqual(previoCiclo.ofertas);
    await control(request, { escenario: 'vacio', fallo: 'ninguno' });
    const inicioRecuperado = page.waitForResponse('**/api/automatizacion/ejecutar');
    await ciclo.click();
    expect((await inicioRecuperado).status()).toBe(202);
    await expect(operaciones).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Ciclo completo en progreso' })).toBeHidden({ timeout: 15000 });
    await abrirPanelMesa(page, 'Diagnósticos');
    await expect(estadoOperativo.getByText('Último ciclo: Sin resultados ·', { exact: false })).toBeVisible();
    const final = await evidencia(request);
    expect(final.historial.at(-1)).toMatchObject({ estado: 'sin_resultados', fin: expect.any(String) });
    await sinDesborde(page);
    await info.attach('SQL-recuperacion-lecturas-proveedor-ciclo', { body: JSON.stringify(final, null, 4), contentType: 'application/json' });
});

const testConPerfilReevaluacion = testConJavaScript.extend<{ perfilReevaluacion: void }>({
    perfilReevaluacion: async ({ request }, usar) => {
        const url = `${api}/api/preferencias`;
        const anterior = await request.get(url, { headers });
        expect(anterior.status()).toBe(200);
        const perfilAnterior = (await anterior.json()).datos.perfil_profesional;
        expect(typeof perfilAnterior).toBe('string');
        const perfil = 'Desarrollo junior JavaScript';
        try {
            const guardado = await request.put(url, { headers, data: { perfil_profesional: perfil } });
            expect(guardado.status()).toBe(200);
            const efectivo = await request.get(url, { headers });
            expect(efectivo.status()).toBe(200);
            expect((await efectivo.json()).datos).toMatchObject({
                perfil_profesional: perfil, perfil_efectivo: { candidato: { perfil_profesional: perfil } },
            });
            await usar();
        } finally {
            const restaurado = await request.put(url, { headers, data: { perfil_profesional: perfilAnterior } });
            expect(restaurado.status()).toBe(200);
            expect((await restaurado.json()).datos.perfil_profesional).toBe(perfilAnterior);
        }
    },
});

testConPerfilReevaluacion('E reevaluación individual y seleccionada conserva resultado anterior ante JSON incompleto y recupera', async ({ page, request, perfilJavaScript: _perfilJavaScript, perfilReevaluacion: _perfilReevaluacion }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?tema=oscuro');
    await abrir(page);
    const antes = await evidencia(request);
    expect(antes.evaluaciones.map((fila: { estado_evaluacion: string }) => fila.estado_evaluacion)).toEqual(['pendiente', 'pendiente']);
    expect(antes.llamadas.filter((llamada: { tipo: string }) => llamada.tipo === 'http')).toEqual([]);
    await control(request, { escenario: 'ia_aprobada_con_evidencia' });
    const individual = page.waitForResponse('**/api/evaluacion/ejecutar');
    await dialogo(page).getByRole('button', { name: 'Reevaluar oferta', exact: true }).click();
    await dialogo(page).getByRole('button', { name: 'Confirmar reevaluación', exact: true }).click();
    const iniciada = await individual;
    expect(iniciada.status()).toBe(200);
    expect(iniciada.request().postDataJSON()).toEqual({ ids: [1] });
    await expect(dialogo(page)).toHaveCount(0);
    await esperarEvaluacion(request);
    await refrescar(page);
    await abrir(page, 'Aprobadas');
    await expect(dialogo(page).getByText('Compatibilidad estimada: 85%', { exact: true })).toBeVisible();
    const correcta = await evidencia(request);
    expect(correcta.evaluaciones[0]).toMatchObject({ estado_evaluacion: 'aprobada', porcentaje_match: 85, firma_criterios_evaluacion: expect.any(String) });
    expect(correcta.evaluaciones[1]).toEqual(antes.evaluaciones[1]);
    await control(request, { escenario: 'ia_incompleta' });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar', exact: true }).click();
    await vista(page).getByRole('checkbox', { name: `Seleccionar en tarjeta ${titulo}`, exact: true }).check();
    const region = seleccionReevaluable(page);
    const confirmacion = confirmacionReevaluacion(page);
    await expect(region.getByText(/^1 oferta seleccionada\./)).toBeVisible();
    await region.getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
    await expect(confirmacion.getByText('IDs elegidos: 1', { exact: true })).toBeVisible();
    const reevaluacionIncompleta = page.waitForResponse(respuesta =>
        new URL(respuesta.url()).pathname === '/api/evaluacion/ejecutar' && respuesta.request().method() === 'POST'
    );
    await confirmacion.getByRole('button', { name: 'Confirmar reevaluación', exact: true }).click();
    const iniciadaIncompleta = await reevaluacionIncompleta;
    expect(iniciadaIncompleta.status()).toBe(200);
    expect(iniciadaIncompleta.request().postDataJSON()).toEqual({ ids: [1] });
    await esperarEvaluacion(request);
    await page.getByRole('button', { name: 'Volver a las ofertas agrupadas', exact: true }).click();
    await refrescar(page);
    await abrir(page, 'Aprobadas');
    await expect(dialogo(page).getByRole('status').getByText('Se conserva la decisión anterior válida.', { exact: true })).toBeVisible();
    await expect(dialogo(page).getByText('Compatibilidad estimada: 85%', { exact: true })).toBeVisible();
    const incompleta = await evidencia(request);
    expect(incompleta.evaluaciones[0]).toMatchObject({ ...correcta.evaluaciones[0], evaluacion_error_mensaje: expect.any(String) });
    expect(incompleta.evaluaciones[1]).toEqual(antes.evaluaciones[1]);
    await page.keyboard.press('Escape');
    await control(request, { escenario: 'ia_aprobada_con_evidencia' });
    await page.goto('/?reevaluar=1');
    await vista(page).getByRole('checkbox', { name: 'Seleccionar ofertas de esta página', exact: true }).check();
    await expect(region.getByText(/^2 ofertas seleccionadas\./)).toBeVisible();
    await region.getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
    await confirmacion.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(confirmacion).toBeHidden();
    expect((await evidencia(request)).llamadas).toEqual(incompleta.llamadas);
    await region.getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
    const seleccionada = page.waitForResponse('**/api/evaluacion/ejecutar');
    await confirmacion.getByRole('button', { name: 'Confirmar reevaluación', exact: true }).click();
    const respuesta = await seleccionada;
    expect(respuesta.status()).toBe(200);
    expect(respuesta.request().postDataJSON().ids.sort()).toEqual([1, 2]);
    await esperarEvaluacion(request);
    const final = await evidencia(request);
    expect(final.evaluaciones.every((fila: { estado_evaluacion: string; evaluacion_error_mensaje: string | null }) => fila.estado_evaluacion === 'aprobada' && fila.evaluacion_error_mensaje === null)).toBe(true);
    expect(final.evaluaciones[0].firma_criterios_evaluacion).toBe(correcta.evaluaciones[0].firma_criterios_evaluacion);
    expect(final.ofertas).toEqual(antes.ofertas);
    await info.attach('SQL-IA-individual-incompleta-seleccionada', { body: JSON.stringify({ correcta, incompleta, final }, null, 4), contentType: 'application/json' });
});

testConJavaScript('F selección inicial 25/90 conserva veredictos tras recargar dos bloques reales', async ({ page, request, perfilJavaScript: _perfilJavaScript }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const escenario = 'ia_decision_binaria';
    const preferencias = `${api}/api/preferencias`;
    const lecturaPreferencias = await request.get(preferencias, { headers });
    expect(lecturaPreferencias.status()).toBe(200);
    const ausenciasPrevias = (await lecturaPreferencias.json()).datos.conocimientos_ausentes ?? [];
    try {
        const guardado = await request.put(preferencias, { headers, data: { conocimientos_ausentes: ['Active Directory'] } });
        expect(guardado.status()).toBe(200);
        await control(request, { reset: true, escenario });
        const carga = await request.post(`${api}/api/scraping/linkedin`, { headers, data: { maxResultados: 2 } });
        expect(carga.status()).toBe(200);
        const virgenes = await evidencia(request);
        expect(virgenes.evaluaciones).toEqual([1, 2].map(id => ({ id, estado_evaluacion: 'pendiente', porcentaje_match: null,
            razon_evaluacion: null, firma_criterios_evaluacion: null, evaluacion_error_mensaje: null })));
        expect(virgenes.llamadas.filter((l: { tipo: string }) => l.tipo === 'http')).toEqual([]);

        await page.goto('/?tema=claro');
        await esperarSincronizadoMesa(page);
        await page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar', exact: true }).click();
        for (const nombre of [titulo, 'Desarrollo junior sintético 2']) {
            await vista(page).getByRole('checkbox', { name: `Seleccionar en tarjeta ${nombre}`, exact: true }).check();
        }
        const region = seleccionReevaluable(page);
        await expect(region.getByText(/^2 ofertas seleccionadas\./)).toBeVisible();
        await region.getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
        const inicio = page.waitForResponse(respuesta => respuesta.request().method() === 'POST'
            && new URL(respuesta.url()).pathname === '/api/evaluacion/ejecutar');
        const confirmacion = confirmacionReevaluacion(page);
        await expect(confirmacion.getByText('IDs elegidos: 1, 2', { exact: true })).toBeVisible();
        await confirmacion.getByRole('button', { name: 'Confirmar reevaluación', exact: true }).click();
        const seleccionada = await inicio;
        expect(seleccionada.status()).toBe(200);
        const payload = seleccionada.request().postDataJSON();
        expect({ ...payload, ids: [...payload.ids].sort() }).toEqual({ ids: [1, 2] });
        expect(await seleccionada.json()).toMatchObject({ exito: true, cantidad: 2 });
        await esperarEvaluacion(request);
        const veredictos = [
            { id: 1, estado_evaluacion: 'aprobada', porcentaje_match: 25 },
            { id: 2, estado_evaluacion: 'rechazada', porcentaje_match: 90 },
        ];
        const persistida = await evidencia(request);
        expect(persistida.evaluaciones).toMatchObject(veredictos.map(fila => ({ ...fila,
            firma_criterios_evaluacion: expect.stringMatching(/^[a-f0-9]{64}$/), evaluacion_error_mensaje: null })));

        await control(request, { escenario, rellenarDecisionBinaria: true });
        let navegada = false;
        const nuevaPagina = page.waitForEvent('framenavigated', marco => marco === page.mainFrame())
            .then(() => { navegada = true; });
        const bloque = (cursorPresente: boolean) => page.waitForResponse(respuesta => {
            const url = new URL(respuesta.url());
            return navegada && respuesta.request().method() === 'GET' && url.pathname === '/api/ofertas/sincronizacion'
                && url.searchParams.get('limite') === '500' && url.searchParams.has('cursor') === cursorPresente;
        });
        const [primero, segundo] = await Promise.all([bloque(false), bloque(true), nuevaPagina, page.reload()]);
        expect(primero.status()).toBe(200);
        expect(segundo.status()).toBe(200);
        const a = await primero.json();
        const b = await segundo.json();
        expect(a).toMatchObject({ exito: true, completada: false, total_inicial: 501, cursor_siguiente: expect.any(String) });
        expect(a.datos).toHaveLength(500);
        expect(a.datos.at(-1)).toMatchObject({ ...veredictos[1], situacion_evaluacion: 'rechazada',
            explicacion_evaluacion: { no_cumplidos: [expect.objectContaining({ requisito: 'Active Directory',
                evidencia_oferta: 'Active Directory es obligatorio', evidencia_perfil: expect.stringContaining('Active Directory') })] } });
        expect(new URL(segundo.url()).searchParams.get('cursor')).toBe(a.cursor_siguiente);
        expect(b).toMatchObject({ exito: true, completada: true, total_inicial: 501, cursor_siguiente: null,
            datos: [{ ...veredictos[0], situacion_evaluacion: 'aprobada' }] });
        await esperarSincronizadoMesa(page);
        await expect(page.getByRole('status', { name: 'Total general', exact: true })).toHaveText('501');
        const filtros = await abrirFiltrosMesa(page);
        await expect(filtros.getByRole('button', { name: 'Sin evaluar 499', exact: true })).toBeVisible();
        await cerrarFiltrosMesa(page);
        for (const [filtro, nombre, porcentaje] of [['Aprobadas 1', titulo, 25], ['Rechazadas 1', 'Desarrollo junior sintético 2', 90]] as const) {
            await elegirFiltro(page, filtro);
            const tarjeta = vista(page).getByRole('listitem', { name: `Oferta: ${nombre}`, exact: true });
            await expect(vista(page).getByRole('listitem', { name: /^Oferta:/ })).toHaveCount(1);
            await expect(tarjeta).toBeVisible();
            await abrirDetalle(page, nombre);
            await expect(dialogo(page, nombre).getByText(`Compatibilidad estimada: ${porcentaje}%`, { exact: true })).toBeVisible();
            await page.keyboard.press('Escape');
        }
        const estadisticas = await request.get(`${api}/api/ofertas/estadisticas`, { headers });
        expect(estadisticas.status()).toBe(200);
        expect((await estadisticas.json()).datos).toEqual({ total: 501, pendientes: 499, aprobadas: 1, rechazadas: 1 });
        const final = await evidencia(request);
        expect(final.evaluaciones.slice(0, 2)).toEqual(persistida.evaluaciones);
        expect(final.evaluaciones.slice(2)).toEqual(Array.from({ length: 499 }, (_, i) => ({ id: i + 3,
            estado_evaluacion: 'pendiente', porcentaje_match: null, razon_evaluacion: null,
            firma_criterios_evaluacion: null, evaluacion_error_mensaje: null })));
        const llamadas = final.llamadas.filter((l: { tipo: string }) => l.tipo === 'http');
        expect(llamadas.map((l: { ofertaSintetica: number }) => l.ofertaSintetica).sort()).toEqual([1, 2]);
        await info.attach('Decision-binaria-seleccion-y-recarga', { contentType: 'application/json', body: JSON.stringify({
            seleccion: payload, llamadas, veredictos: persistida.evaluaciones,
            bloques: [a.datos.length, b.datos.length], rellenosSinEvaluar: 499,
        }, null, 2) });
    } finally {
        const restaurado = await request.put(preferencias, { headers, data: { conocimientos_ausentes: ausenciasPrevias } });
        expect(restaurado.status()).toBe(200);
    }
});

test('B/D interrupción de sincronización reanuda; rechazo SQL revierte estado sin tocar IA', async ({ page, request }, info) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/?tema=claro');
    await esperarSincronizadoMesa(page);
    const antes = await evidencia(request);
    let liberar!: () => void;
    const retenida = new Promise<void>(resolve => { liberar = resolve; });
    let finalizarRuta!: () => void;
    const rutaTerminada = new Promise<void>(resolve => { finalizarRuta = resolve; });
    const retener = async (ruta: import('@playwright/test').Route) => {
        await retenida;
        try { await ruta.abort('aborted'); } finally { finalizarRuta(); }
    };
    await page.route('**/api/ofertas/sincronizacion?*', retener);
    await page.getByRole('button', { name: 'Actualizar listado integrado', exact: true }).click();
    await expect(page.getByText('Sincronizando ofertas:', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'CANCELAR', exact: true }).click();
    await expect(page.getByText('Estado de sincronización: cancelada.', { exact: false })).toBeVisible();
    liberar();
    await rutaTerminada;
    await page.unroute('**/api/ofertas/sincronizacion?*', retener);
    const reanudada = page.waitForResponse('**/api/ofertas/sincronizacion?*');
    await page.getByRole('button', { name: 'REANUDAR', exact: true }).click();
    expect((await reanudada).status()).toBe(200);
    await esperarSincronizadoMesa(page);
    await abrir(page);
    await expect(dialogo(page).getByRole('link', { name: 'Abrir oferta en página original' })).toBeFocused();
    await control(request, { fallo: 'persistencia' });
    const selector = dialogo(page).getByRole('combobox', { name: 'Estado manual actual' });
    await selector.focus();
    await selector.press('Space');
    const cambio = page.waitForResponse('**/api/ofertas/*/postulacion');
    await page.getByRole('option', { name: 'CV enviado', exact: true }).click();
    expect((await cambio).status()).toBe(500);
    await expect(page.getByText('Postulación no guardada', { exact: true })).toBeVisible();
    await expect(dialogo(page)).toBeHidden();
    await abrir(page);
    await expect(selector).toContainText('No postulado');
    const final = await evidencia(request);
    expect(final.ofertas).toEqual(antes.ofertas);
    expect(final.evaluaciones).toEqual(antes.evaluaciones);
    expect(final.llamadas).toEqual(antes.llamadas);
    await control(request, { fallo: 'ninguno' });
    await info.attach('SQL-interrupcion-rollback', { body: JSON.stringify(final, null, 4), contentType: 'application/json' });
});
