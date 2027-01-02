import { test, expect, Page } from '@playwright/test';
const FECHA_TABLA = '2026-10-19T12:00:00.000Z';

const vista = (page: Page) => page.locator('.vista-desktop:visible, .vista-mobile:visible');
const tarjetas = (page: Page) => page.locator('.card-oferta:visible');
const filas = (page: Page) => page.locator('.p-datatable-tbody:visible > tr');
const buscar = (page: Page) => vista(page).getByRole('textbox');
const seleccionPagina = (page: Page) => vista(page).getByRole('checkbox', { name: 'Seleccionar ofertas de esta página', exact: true });
const barra = (page: Page) => page.getByRole('toolbar', { name: 'Acciones masivas sobre ofertas seleccionadas' });
const reevaluacion = (page: Page) => page.getByRole('region', { name: 'Volver a evaluar ofertas seleccionadas', exact: true });
const escrituras = async (page: Page): Promise<{ metodo: string; ruta: string; cuerpo: unknown }[]> =>
    JSON.parse(await page.getByLabel('Cuerpos simulados').textContent() || '[]');

async function iniciar(page: Page, parametros = 'tabla=1') {
    await page.goto(`/?${parametros}`);
    await page.getByText('Registro del fixture', { exact: true }).click();
    await expect(vista(page)).toHaveCount(1);
}

async function filtrarAngular(page: Page, sufijo = '') {
    await buscar(page).fill(`Angular junior${sufijo}`);
    // PrimeNG difiere el filtro desktop; espero su DOM incluso en la vista móvil.
    const tablaActiva = vista(page).locator('..').locator('.p-datatable-tbody > tr');
    await expect(tablaActiva).toHaveCount(sufijo ? 1 : 20);
    await expect(tablaActiva).toContainText(Array(sufijo ? 1 : 20).fill(`Angular junior${sufijo}`));
}

async function destinoBulk(page: Page, nombre = 'CV enviado') {
    await barra(page).getByRole('combobox').click();
    await page.getByRole('option', { name: nombre, exact: true }).click();
}

async function sinDesborde(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
}

test.beforeEach(async ({ context, page }) => {
    await context.route('**/*', ruta => new URL(ruta.request().url()).origin === 'http://127.0.0.1:4350' ? ruta.continue() : ruta.abort());
    await page.clock.setFixedTime(new Date(FECHA_TABLA));
});

test('búsqueda desktop por título, empresa, ubicación, acentos, mayúsculas y espacios conserva contains', async ({ page }) => {
    await iniciar(page);
    for (const [texto, cantidad] of [['ANGULAR JUNIOR', 20], ['tecnologia del rio', 1], ['CORDOBA', 1], [' ', 20]] as const) {
        await buscar(page).fill(texto);
        await expect(filas(page)).toHaveCount(cantidad);
        if (cantidad === 1) await expect(vista(page).getByText('1 resultado', { exact: true })).toBeVisible();
    }
    await buscar(page).fill(' Angular ');
    await expect(vista(page).getByText('0 resultados', { exact: true })).toBeVisible();
    await expect(vista(page).getByRole('status')).toContainText('No hay ofertas que coincidan');
    await vista(page).getByRole('button', { name: 'Limpiar filtros' }).click();
    await expect(buscar(page)).toHaveValue('');
    await expect(filas(page)).toHaveCount(20);
    expect(await escrituras(page)).toEqual([]);
});

test('#156: la opción conserva texto y foco, vuelve a la primera página y se limpia', async ({ page }) => {
    await iniciar(page);
    const opcion = vista(page).getByRole('checkbox', { name: 'Incluir descripción' });
    await filtrarAngular(page);
    await vista(page).locator('.p-paginator-next').click();
    await expect(vista(page).locator('.p-paginator-page[aria-current="page"]')).toHaveText('2');
    await seleccionPagina(page).check();
    await reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
    const confirmacion = page.getByRole('region', { name: 'Confirmar reevaluación' });
    await expect(confirmacion).toBeVisible();
    await buscar(page).focus();
    await page.keyboard.press('Tab');
    await expect(opcion).toBeFocused();
    await expect(opcion).not.toBeChecked();
    await page.keyboard.press('Space');
    await expect(opcion).toBeChecked();
    await expect(opcion).toBeFocused();
    await expect(buscar(page)).toHaveValue('Angular junior');
    await expect(vista(page).locator('.p-paginator-page[aria-current="page"]')).toHaveText('1');
    await expect(barra(page)).toBeHidden();
    await expect(confirmacion).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(opcion).toBeChecked();
    await buscar(page).focus();
    await page.keyboard.press('Tab');
    await expect(opcion).toBeFocused();
    await page.keyboard.press('Space');
    await expect(opcion).not.toBeChecked();
    await expect(opcion).toBeFocused();
    await opcion.check();
    await buscar(page).fill('Sin coincidencias');
    await vista(page).getByRole('button', { name: 'Limpiar filtros' }).click();
    await expect(opcion).not.toBeChecked();
    await expect(buscar(page)).toHaveValue('');
    await sinDesborde(page);
    expect(await escrituras(page)).toEqual([]);
});

test('#156: ordenar durante el filtro no borra la selección posterior de página 2', async ({ page }) => {
    await iniciar(page);
    await filtrarAngular(page);
    const inicio = new Date(FECHA_TABLA);
    await page.clock.install({ time: inicio });
    await page.clock.pauseAt(new Date(inicio.getTime() + 1000));
    const pulsar = async (control: ReturnType<Page['locator']>) => {
        // Avanzo sólo lo necesario para renderizar, sin agotar los 300 ms del filtro.
        await control.evaluate(elemento => (elemento as HTMLElement).click());
        await page.clock.runFor(20);
    };
    const pagina = vista(page).locator('.p-paginator-page[aria-current="page"]');
    const confirmacion = page.getByRole('region', { name: 'Confirmar reevaluación' });
    const seleccion = filas(page).first().getByRole('checkbox');
    await pulsar(vista(page).getByRole('checkbox', { name: 'Incluir descripción' }));
    await pulsar(vista(page).locator('th.columna-titulo'));
    await pulsar(vista(page).locator('.p-paginator-next'));
    await expect(pagina).toHaveText('2');
    const idVisible = await seleccion.getAttribute('aria-label');
    await pulsar(seleccion);
    await pulsar(reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }));
    await expect(confirmacion).toBeVisible();
    await expect(seleccion).toBeChecked();

    await page.clock.runFor(400);
    await expect(pagina).toHaveText('2');
    await expect(seleccion).toHaveAttribute('aria-label', idVisible!);
    await expect(seleccion).toBeChecked();
    await expect(confirmacion).toBeVisible();
    expect(await escrituras(page)).toEqual([]);
});

test('#156: mismos IDs y contadores con descripción, ámbito y plataforma sin solicitudes', async ({ page }) => {
    await iniciar(page, 'tabla=1&gruposAprobadas=1');
    const registro = page.getByLabel('Llamadas simuladas');
    await expect(registro).toContainText('GET /ofertas/sincronizacion');
    const llamadas = await registro.textContent();
    const sinEvaluar = page.getByRole('button', { name: /^Sin evaluar/ });
    await sinEvaluar.click();
    await page.getByRole('combobox', { name: 'FILTRAR POR PLATAFORMA' }).click();
    await page.getByRole('option', { name: 'LinkedIn', exact: true }).click();
    await buscar(page).fill('ANGULAR');
    await expect(filas(page).locator('.titulo-texto')).toHaveText(['Angular #1601']);
    await vista(page).getByRole('checkbox', { name: 'Incluir descripción' }).check();
    const ids = async (titulos: ReturnType<Page['locator']>) => (await titulos.allTextContents()).map(titulo => Number(titulo.split('#')[1])).sort();
    await expect.poll(() => ids(filas(page).locator('.titulo-texto'))).toEqual([1601, 1603]);
    await expect(vista(page).getByText('2 resultados', { exact: true })).toBeVisible();
    await expect(filas(page).filter({ hasText: 'Extracto guardado:' })).toHaveCount(0);
    const idsEscritorio = await ids(filas(page).locator('.titulo-texto'));
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => ids(tarjetas(page).locator('.card-oferta__titulo'))).toEqual(idsEscritorio);
    await expect(vista(page).getByText('2 ofertas', { exact: true })).toBeVisible();
    await expect(tarjetas(page).filter({ hasText: 'Extracto guardado:' })).toHaveCount(0);
    await expect(sinEvaluar).toHaveAccessibleName('Sin evaluar 2');
    expect(await registro.textContent()).toBe(llamadas);
    expect(await escrituras(page)).toEqual([]);
});

test('#180: al cambiar el filtro conserva búsqueda y reinicia la selección sin enviar solicitudes', async ({ page }) => {
    await iniciar(page, 'tabla=1&gruposAprobadas=1');
    const registro = page.getByLabel('Llamadas simuladas');
    await expect(registro).toContainText('GET /ofertas/sincronizacion');
    await expect(filas(page)).toHaveCount(4);
    const llamadasIniciales = await registro.textContent();
    const aprobadas = page.getByRole('button', { name: 'Aprobadas 0', exact: true });
    const grupos = page.getByRole('group', { name: 'Grupos de Aprobadas' });
    const sinEvaluar = page.getByRole('button', { name: /^Sin evaluar/ });
    const rechazadas = page.getByRole('button', { name: /^Rechazadas/ });
    const confirmacion = page.getByRole('region', { name: 'Confirmar reevaluación', exact: true });
    await aprobadas.click();
    await expect(grupos).toHaveCount(0);
    await sinEvaluar.click();
    await page.getByRole('combobox', { name: 'FILTRAR POR PLATAFORMA' }).click();
    await page.getByRole('option', { name: 'LinkedIn', exact: true }).click();
    await buscar(page).fill('Angular');
    await expect(filas(page).locator('.titulo-texto')).toHaveText(['Angular #1601']);
    await seleccionPagina(page).check();
    await reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
    await expect(confirmacion).toBeVisible();
    await rechazadas.click();
    await expect(rechazadas).toBeFocused();
    await expect(confirmacion).toBeHidden();
    await expect(barra(page)).toBeHidden();
    await expect(filas(page).locator('.titulo-texto')).toHaveText(['Angular #1604']);
    const idsEscritorio = await filas(page).locator('.titulo-texto').allTextContents();
    await page.setViewportSize({ width: 380, height: 800 });
    await expect(buscar(page)).toHaveValue('Angular');
    await expect(tarjetas(page).locator('.card-oferta__titulo')).toHaveText(idsEscritorio);
    await seleccionPagina(page).check();
    await expect(barra(page)).toBeVisible();
    await sinEvaluar.click();
    await expect(barra(page)).toBeHidden();
    await expect(tarjetas(page).locator('.card-oferta__titulo')).toHaveText(['Angular #1601']);
    await expect(aprobadas).toBeVisible();
    expect(await registro.textContent()).toBe(llamadasIniciales);
    expect(await escrituras(page)).toEqual([]);
});

test('plataforma, evaluación, ordenamiento y búsqueda revalidan selección sin escrituras', async ({ page }) => {
    await iniciar(page);
    await filtrarAngular(page);
    await seleccionPagina(page).check();
    await expect(barra(page)).toContainText('20 ofertas seleccionadas');
    await page.getByRole('combobox', { name: 'FILTRAR POR PLATAFORMA', exact: true }).click();
    await page.getByRole('option', { name: 'LinkedIn', exact: true }).click();
    await expect(barra(page)).toContainText('10 ofertas seleccionadas');
    await expect(page.locator('.seleccion-filtrada-aviso')).toContainText('Se excluyeron 10 ofertas');
    await expect(filas(page).locator('.columna-plataforma .tag-plataforma-origen')).toHaveText(Array(20).fill('LINKEDIN'));
    await seleccionPagina(page).check();
    await page.getByRole('button', { name: /^Rechazadas/i }).click();
    await expect(barra(page)).toBeHidden();
    await buscar(page).fill('');
    await expect(filas(page)).toHaveCount(1);
    await page.getByRole('button', { name: /^Aprobadas/i }).click();
    await filtrarAngular(page);
    await seleccionPagina(page).check();
    await vista(page).getByRole('columnheader', { name: /TÍTULO/ }).click();
    await expect(barra(page)).toContainText('20 ofertas seleccionadas');
    await expect(vista(page).getByRole('columnheader', { name: /TÍTULO/ })).toHaveAttribute('aria-sort', 'ascending');
    await buscar(page).fill('Córdoba');
    await expect(barra(page)).toContainText('1 oferta seleccionada');
    await expect(page.locator('.seleccion-filtrada-aviso')).toContainText('Se excluyeron 19 ofertas');
    await expect(filas(page)).toHaveCount(1);
    expect(await escrituras(page)).toEqual([]);
});

test('página desktop final parcial y payload masivo sólo de sus cinco IDs visibles', async ({ page }) => {
    await iniciar(page);
    await filtrarAngular(page);
    await seleccionPagina(page).check();
    await vista(page).locator('.p-paginator-next').click();
    await expect(barra(page)).toBeHidden();
    await expect(reevaluacion(page)).toContainText('20 ofertas seleccionadas');
    await vista(page).locator('.p-paginator-next').click();
    await expect(filas(page)).toHaveCount(5);
    await seleccionPagina(page).check();
    await expect(barra(page)).toContainText('5 en esta página (de 25 seleccionadas)');
    await destinoBulk(page);
    await barra(page).getByRole('button', { name: 'Aplicar acción masiva' }).click();
    await expect(page.getByText('Acción masiva guardada', { exact: true })).toBeVisible();
    expect(await escrituras(page)).toEqual([{ metodo: 'PATCH', ruta: '/ofertas/bulk/postulacion',
        cuerpo: { ids: [1041,1042,1043,1044,1045], estado_postulacion: 'cv_enviado' } }]);
    // Los 5 enviados salieron de la vista Aprobadas y se conservan los 20 seleccionados de página 1.
    await expect(barra(page)).toContainText('20 ofertas seleccionadas');
    await expect(reevaluacion(page)).toContainText('20 ofertas seleccionadas');
});

test('ambas barras independientes, cancelación, error recuperable y no doble envío', async ({ page }) => {
    await iniciar(page, 'tabla=1&errorBulk=1');
    await filtrarAngular(page, ' 01');
    await expect(barra(page)).toBeHidden();
    await seleccionPagina(page).check();
    await expect(reevaluacion(page)).toContainText('1 oferta seleccionada');
    await expect(barra(page)).toContainText('1 oferta seleccionada');
    await destinoBulk(page);
    await barra(page).getByRole('button', { name: 'Quitar selección de esta página' }).click();
    await expect(barra(page)).toBeHidden();
    expect(await escrituras(page)).toEqual([]);
    await seleccionPagina(page).check();
    await destinoBulk(page);
    const aplicar = barra(page).getByRole('button', { name: 'Aplicar acción masiva' });
    await aplicar.dblclick();
    await expect(page.getByText('Acción masiva no guardada', { exact: true })).toBeVisible();
    await expect(barra(page)).toContainText('1 oferta seleccionada');
    expect(await escrituras(page)).toHaveLength(1);
    await aplicar.click();
    await expect(page.getByText('Acción masiva guardada', { exact: true })).toBeVisible();
    expect(await escrituras(page)).toHaveLength(2);
    expect((await escrituras(page)).map(p => p.cuerpo)).toEqual(Array(2).fill({ ids: [1001], estado_postulacion: 'cv_enviado' }));
    await expect(barra(page)).toBeHidden();
    await expect(reevaluacion(page)).toBeHidden();
});

test('reevaluación exige confirmar, cancelar no escribe y un doble clic envía una sola vez', async ({ page }) => {
    await iniciar(page);
    await filtrarAngular(page, ' 01');
    await seleccionPagina(page).check();
    await reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
    const confirmacion = page.getByRole('region', { name: 'Confirmar reevaluación', exact: true });
    await expect(confirmacion).toContainText('llamadas pagas');
    await confirmacion.getByRole('button', { name: 'Cancelar', exact: true }).click();
    expect(await escrituras(page)).toEqual([]);
    await reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
    await confirmacion.getByRole('button', { name: 'Confirmar reevaluación', exact: true }).dblclick();
    await expect(confirmacion).toBeHidden();
    const peticiones = await escrituras(page);
    expect(peticiones).toHaveLength(1);
    expect(peticiones[0].ruta).toBe('/evaluacion/ejecutar');
    expect(peticiones[0].cuerpo).toMatchObject({ ids: [1001] });
});

for (const [nombre, width, height] of [['escritorio', 1440, 900], ['movil', 360, 800]] as const) {
    test(`#150: revisar fallos sin escribir, reentrar y confirmar en ${nombre}`, async ({ context, page }, info) => {
        page.setDefaultTimeout(4000);
        const destino = 'https://example.invalid/ofertas/501';
        await context.route(destino, ruta => ruta.fulfill({ status: 200, body: 'Aviso simulado' }));
        await page.setViewportSize({ width, height });
        await iniciar(page, 'tabla=1&tema=claro');
        const revisar = page.getByRole('button', { name: 'Revisar fallos', exact: true });
        const entradaGeneral = page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar', exact: true });
        const filtro = page.getByRole('checkbox', { name: 'Sólo últimas evaluaciones fallidas', exact: true });
        const plataforma = page.getByRole('combobox', { name: 'FILTRAR POR PLATAFORMA' });
        const modo = page.getByRole('region', { name: 'Selección para reevaluación' });
        const titulo = modo.getByRole('heading', { name: 'Seleccionar ofertas para reevaluar' });
        const confirmacion = modo.getByRole('region', { name: 'Confirmar reevaluación' });
        const preparar = reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas' });
        const ofertas = nombre === 'movil' ? tarjetas(page) : filas(page);
        const conservada = ofertas.filter({ hasText: 'Caso reevaluacion-fallida' });
        const registro = page.getByLabel('Llamadas simuladas');
        const progreso = async () => (await registro.textContent() ?? '').split('\n')
            .filter(linea => linea === 'GET /evaluacion/progreso');
        const elegirPlataforma = async (valor: string) => {
            await plataforma.click();
            await page.getByRole('option', { name: valor, exact: true }).click();
        };

        await page.getByText('Registro del fixture', { exact: true }).click();
        await elegirPlataforma('LinkedIn');
        const progresoPrevio = await progreso();
        await expect(revisar).toBeEnabled();
        await revisar.focus();
        await page.keyboard.press('Enter');
        await expect(titulo).toBeFocused();
        await expect(plataforma).toContainText('LinkedIn');
        await expect(filtro).toBeChecked();
        await expect(buscar(page)).toHaveValue('');
        await expect(ofertas).toHaveCount(2);
        await expect(ofertas.filter({ hasText: 'Caso error' })).toBeVisible();
        await expect(conservada).toContainText('Resultado anterior conservado');
        await expect(reevaluacion(page)).toBeHidden();
        await expect(confirmacion).toBeHidden();
        await sinDesborde(page);
        await page.screenshot({ path: info.outputPath('despues-selector.png'), fullPage: true });

        const original = conservada.getByRole('link', { name: 'Ver original de Caso reevaluacion-fallida' });
        const [nueva] = await Promise.all([context.waitForEvent('page'), original.click()]);
        await expect(nueva.getByText('Aviso simulado')).toBeVisible();
        await nueva.close();
        await page.bringToFront();
        await conservada.getByRole('button', { name: 'Ver detalle de Caso reevaluacion-fallida' }).click();
        const detalle = page.getByRole('dialog');
        await expect(detalle.getByText('Aprobada', { exact: true })).toBeVisible();
        await expect(detalle.getByText('Se conserva la decisión anterior válida.', { exact: true })).toBeVisible();
        await expect(detalle.getByText('Motivo: Cumplo Angular y el nivel junior. Debo confirmar el horario; Docker es deseable.',
            { exact: true })).toBeVisible();
        await detalle.getByRole('button', { name: 'Cerrar detalle de oferta' }).click();
        await expect(detalle).toBeHidden();

        await buscar(page).fill('Caso reevaluacion-fallida');
        await expect(ofertas).toHaveCount(1);
        await conservada.getByRole('checkbox').check();
        await preparar.click();
        await expect(confirmacion).toContainText('llamadas pagas');
        await revisar.click();
        await expect(titulo).toBeFocused();
        await expect(buscar(page)).toHaveValue('');
        await expect(ofertas).toHaveCount(2);
        await expect(conservada.getByRole('checkbox')).not.toBeChecked();
        await expect(confirmacion).toBeHidden();

        await elegirPlataforma('GetOnBrd');
        await expect(vista(page).getByText(/No hay ofertas que coincidan/)).toBeVisible();
        await expect(modo).toContainText('30 días');
        await page.getByRole('button', { name: 'Volver a las ofertas agrupadas' }).click();
        await expect(entradaGeneral).toBeFocused();
        await expect(filtro).toHaveCount(0);
        await entradaGeneral.press('Enter');
        await expect(filtro).not.toBeChecked();
        await revisar.click();
        await elegirPlataforma('LinkedIn');
        await conservada.getByRole('checkbox').check();
        await preparar.click();
        await confirmacion.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(confirmacion).toBeHidden();
        await conservada.getByRole('checkbox').uncheck();
        await conservada.getByRole('checkbox').check();
        await preparar.click();
        expect(await progreso()).toEqual(progresoPrevio);
        expect(await escrituras(page)).toEqual([]);
        await confirmacion.getByRole('button', { name: 'Confirmar reevaluación', exact: true }).click();
        await expect(confirmacion).toBeHidden();
        expect(await escrituras(page)).toEqual([{ metodo: 'POST', ruta: '/evaluacion/ejecutar', cuerpo: { ids: [2004] } }]);
    });
}

for (const escenario of ['cancelada', 'fallida'] as const) {
    test(`#150 vigencia: bloquea reevaluar con la lectura ${escenario} y exige selección nueva al recuperar`, async ({ page }) => {
        await iniciar(page, `tabla=1&lecturaFallos=${escenario}`);
        await expect(page.getByText('Estado de sincronización: completada.', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Revisar fallos', exact: true }).click();
        const modo = page.getByRole('region', { name: 'Selección para reevaluación' });
        const vieja = filas(page).filter({ hasText: 'Caso error' });
        const vigente = filas(page).filter({ hasText: 'Caso reevaluacion-fallida' });
        const confirmacion = modo.getByRole('region', { name: 'Confirmar reevaluación' });
        const preparar = reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas' });

        if (escenario === 'cancelada') {
            await page.getByRole('button', { name: 'CANCELAR', exact: true }).click();
            await expect(page.getByText(/Estado de sincronización: cancelada/)).toBeVisible();
        } else {
            await expect(page.getByText(/Estado de sincronización: fallida/)).toBeVisible();
            await expect(vieja.getByRole('checkbox')).toBeDisabled();
            const estado = vieja.getByRole('combobox');
            await estado.click();
            await page.getByRole('option', { name: 'CV enviado', exact: true }).click();
            await expect(estado).toHaveText('CV enviado');
            await expect(estado).toBeEnabled();
        }

        await expect(vieja).toBeVisible();
        await expect(vieja.getByRole('checkbox')).toBeDisabled();
        await expect(confirmacion).toHaveCount(0);
        expect(await escrituras(page)).toEqual(escenario === 'cancelada' ? [] : [
            { metodo: 'PATCH', ruta: '/ofertas/2003/postulacion', cuerpo: { estado_postulacion: 'cv_enviado' } },
        ]);

        await page.getByRole('button', { name: escenario === 'cancelada' ? 'REANUDAR' : 'REINTENTAR', exact: true }).click();
        await expect(vieja).toHaveCount(0);
        await expect(vigente.getByRole('checkbox')).not.toBeChecked();
        await expect(confirmacion).toHaveCount(0);
        await vigente.getByRole('checkbox').check();
        await preparar.click();
        await confirmacion.getByRole('button', { name: 'Confirmar reevaluación', exact: true }).click();
        expect((await escrituras(page)).filter(solicitud => solicitud.metodo === 'POST')).toEqual([
            { metodo: 'POST', ruta: '/evaluacion/ejecutar', cuerpo: { ids: [2004] } },
        ]);
    });
}

test('#150 vigencia: volver a la consulta no habilita reevaluar datos sin confirmar', async ({ page }) => {
    await iniciar(page, 'tabla=1&lecturaFallos=cancelada');
    await expect(page.getByText('Estado de sincronización: completada.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Revisar fallos', exact: true }).click();
    await page.getByRole('button', { name: 'CANCELAR', exact: true }).click();
    await expect(page.getByText(/Estado de sincronización: cancelada/)).toBeVisible();
    await page.getByRole('button', { name: 'Volver a las ofertas agrupadas' }).click();
    await page.getByRole('button', { name: /^Con fallo técnico/ }).click();
    const vieja = filas(page).filter({ hasText: 'Caso error' });
    await expect(vieja.getByRole('combobox')).toBeEnabled();
    await vieja.getByRole('checkbox').check();
    await expect(barra(page)).toContainText('1 oferta seleccionada');
    await expect(reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas' })).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Confirmar reevaluación' })).toHaveCount(0);
    expect(await escrituras(page)).toEqual([]);
});

test('#142: activar el filtro desde la tercera página de escritorio muestra ambos fallos', async ({ page }) => {
    await iniciar(page);
    await page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar', exact: true }).click();
    const siguiente = vista(page).locator('.p-paginator-next');
    await siguiente.click();
    await siguiente.click();
    await expect(vista(page).locator('.p-paginator-page[aria-current="page"]')).toHaveText('3');
    await expect(buscar(page)).toHaveValue('');

    await page.getByRole('checkbox', { name: 'Sólo últimas evaluaciones fallidas' }).check();
    await expect(filas(page)).toHaveCount(2);
    await expect(filas(page).filter({ hasText: 'Caso reevaluacion-fallida' })).toBeVisible();
    await expect(filas(page).filter({ hasText: 'Caso error' })).toBeVisible();
    expect(await escrituras(page)).toEqual([]);
});

for (const [dispositivo, width, height] of [['escritorio', 1440, 900], ['movil', 360, 800]] as const) {
    for (const tema of ['claro', 'oscuro']) {
        test(`#142: filtro y confirmación en ${dispositivo} ${tema}`, async ({ context, page }, info) => {
            const destino = 'https://example.invalid/ofertas/501';
            await context.route(destino, ruta => ruta.fulfill({ status: 200, body: 'Aviso simulado' }));
            await page.setViewportSize({ width, height });
            await iniciar(page, `tabla=1&tema=${tema}`);
            const filtro = page.getByRole('checkbox', { name: 'Sólo últimas evaluaciones fallidas', exact: true });
            const entrar = page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar', exact: true });
            const registro = page.getByLabel('Llamadas simuladas');
            await expect(filtro).toHaveCount(0);
            await entrar.click();
            const modo = page.getByRole('region', { name: 'Selección para reevaluación' });
            const confirmacion = modo.getByRole('region', { name: 'Confirmar reevaluación' });
            const preparar = reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas' });
            const ofertas = dispositivo === 'movil' ? tarjetas(page) : filas(page);
            const conservada = ofertas.filter({ hasText: 'Caso reevaluacion-fallida' });
            await expect(filtro).not.toBeChecked();
            await buscar(page).fill('Angular junior 01');
            await expect(ofertas).toHaveCount(1);
            await ofertas.filter({ hasText: 'Angular junior 01' }).getByRole('checkbox').check();
            await preparar.click();
            await expect(confirmacion).toContainText('llamadas pagas');
            const llamadasAlEntrar = await registro.textContent();

            await filtro.focus();
            await filtro.press('Space');
            await expect(filtro).toBeChecked();
            await expect(filtro).toBeFocused();
            await expect(filtro).toHaveCSS('outline-style', 'solid');
            await expect(reevaluacion(page)).toBeHidden();
            await expect(confirmacion).toBeHidden();
            await expect(modo.getByRole('status')).toContainText('No hay ofertas que coincidan');
            await modo.getByRole('button', { name: 'Limpiar filtros' }).click();
            await expect(filtro).not.toBeChecked();
            await expect(buscar(page)).toHaveValue('');
            await expect(reevaluacion(page)).toBeHidden();

            await filtro.check();
            await expect(ofertas).toHaveCount(2);
            await expect(vista(page).getByText(dispositivo === 'movil' ? '2 ofertas' : '2 resultados', { exact: true })).toBeVisible();
            await expect(ofertas.filter({ hasText: 'Caso error' })).toBeVisible();
            await expect(conservada).toContainText('Resultado anterior conservado');
            await buscar(page).fill('Caso reevaluacion-fallida');
            await expect(ofertas).toHaveCount(1);
            await modo.scrollIntoViewIfNeeded();
            await sinDesborde(page);
            await page.screenshot({ path: info.outputPath(`despues-${dispositivo}-${tema}.png`) });

            const original = conservada.getByRole('link', { name: 'Ver original de Caso reevaluacion-fallida' });
            const [nueva] = await Promise.all([context.waitForEvent('page'), original.click()]);
            await expect(nueva.getByText('Aviso simulado')).toBeVisible();
            await nueva.close();
            await conservada.getByRole('button', { name: 'Ver detalle de Caso reevaluacion-fallida' }).click();
            await expect(page.getByRole('dialog')).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toBeHidden();

            await conservada.getByRole('checkbox').check();
            await preparar.click();
            await filtro.uncheck(); // En #207 el mismo ID sigue en el conjunto filtrado: conserva la selección y cierra la confirmación.
            await expect(conservada.getByRole('checkbox')).toBeChecked();
            await expect(confirmacion).toBeHidden();
            expect(await registro.textContent()).toBe(llamadasAlEntrar);
            expect(await escrituras(page)).toEqual([]);

            await filtro.check();
            await expect(conservada.getByRole('checkbox')).toBeChecked();
            await preparar.click();
            await confirmacion.getByRole('button', { name: 'Cancelar', exact: true }).click();
            await expect(confirmacion).toBeHidden();
            expect(await escrituras(page)).toEqual([]);
            await preparar.click();
            await confirmacion.getByRole('button', { name: 'Confirmar reevaluación', exact: true }).click();
            await expect(confirmacion).toBeHidden();
            expect(await escrituras(page)).toEqual([{ metodo: 'POST', ruta: '/evaluacion/ejecutar', cuerpo: { ids: [2004] } }]);
            await page.getByRole('button', { name: 'Volver a las ofertas agrupadas' }).click();
            await expect(filtro).toHaveCount(0);
            await entrar.click();
            await expect(filtro).not.toBeChecked();
        });
    }
}

for (const { nombre, width, height } of [
    { nombre: 'escritorio', width: 1440, height: 900 }, { nombre: 'movil', width: 390, height: 844 },
]) {
    test(`@issue122 reaparecida: cancelar, refrescar y confirmar en ${nombre}`, async ({ context, page }, testInfo) => {
        const redInesperada: string[] = [];
        await context.route('**/*', ruta => {
            const solicitud = ruta.request();
            const url = new URL(solicitud.url());
            if (/^\/api(?:\/|$)/.test(url.pathname) || !/^(GET|HEAD)$/.test(solicitud.method())) {
                redInesperada.push(`${solicitud.method()} ${url.origin}${url.pathname}`);
                return ruta.abort();
            }
            return ruta.fallback(); // Mantengo el bloqueo de origen del beforeEach.
        });
        await page.setViewportSize({ width, height });
        await iniciar(page, 'tabla=1&issue122=1');
        const modo = page.getByRole('region', { name: 'Selección para reevaluación', exact: true });
        await expect(modo).toBeHidden();
        await page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar', exact: true }).click();
        const movil = nombre === 'movil';
        const ofertas = movil ? tarjetas(page) : filas(page);
        const reaparecida = ofertas.filter({ hasText: 'Angular junior 01' });
        const vecina = ofertas.filter({ hasText: 'Angular junior 02' });
        const elegida = reaparecida.getByRole('checkbox');
        const noElegida = vecina.getByRole('checkbox');
        const iniciarReevaluacion = reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true });
        const confirmacion = modo.getByRole('region', { name: 'Confirmar reevaluación', exact: true });
        const registro = page.getByLabel('Llamadas simuladas');
        const metodosDeEscritura = async () => (await registro.textContent() || '').split('\n')
            .filter(linea => linea && !/^(GET|HEAD) /.test(linea));
        const sinEnvios = async () => {
            expect(await escrituras(page)).toEqual([]);
            expect(await metodosDeEscritura()).toEqual([]);
            expect(redInesperada).toEqual([]);
        };
        const verificarResultadoYSeguimiento = async () => {
            const abrir = movil ? reaparecida.getByRole('heading', { name: 'Angular junior 01' })
                : reaparecida.getByRole('button', { name: 'Ver detalle de Angular junior 01', exact: true });
            await abrir.click();
            const detalle = page.getByRole('dialog');
            await expect(detalle.getByRole('heading', { name: 'Angular junior 01', exact: true })).toBeVisible();
            await expect(detalle.getByText('Sin evaluar', { exact: true })).toBeVisible();
            await expect(detalle.getByText('Evaluación anterior', { exact: true })).toHaveCount(0);
            await expect(detalle.locator('.tag-match')).toHaveCount(0);
            await expect(detalle.getByText('Información registrada: Evaluación sintética anterior: falta confirmar el horario.',
                { exact: true })).toBeVisible();
            await expect(detalle.getByRole('combobox', { name: 'Estado manual actual' })).toHaveText('CV enviado');
            await expect(detalle.getByLabel('Fecha de envío, si se conoce')).toHaveValue('2026-09-11');
            await expect(detalle.getByLabel('Nota de seguimiento')).toHaveValue('Seguimiento sintético: pendiente de respuesta.');
            await page.keyboard.press('Escape');
            await expect(detalle).toBeHidden();
        };
        const verificarSeleccion = async () => {
            await expect(elegida).toBeChecked();
            await expect(noElegida).not.toBeChecked();
            await expect(reevaluacion(page)).toContainText('1 oferta seleccionada');
        };
        await expect(modo).toBeVisible();
        await expect(reaparecida.getByText('Sin evaluar', { exact: true })).toBeVisible();
        await expect(reaparecida.getByText(/09\/09\/26.*18\/10\/26/).filter({ visible: true })).toBeVisible();
        await expect(reaparecida.getByText(/Pub.*17\/10\/26/).filter({ visible: true })).toBeVisible();
        await expect(elegida).toBeEnabled();
        await expect(elegida).not.toBeChecked();
        await expect(noElegida).toBeVisible();
        await expect(noElegida).not.toBeChecked();
        await expect(reevaluacion(page)).toBeHidden();
        await expect(confirmacion).toBeHidden();
        await verificarResultadoYSeguimiento();
        await sinEnvios();

        await elegida.check();
        await verificarSeleccion();
        await expect(iniciarReevaluacion).toBeEnabled();
        await reevaluacion(page).evaluate(elemento => elemento.scrollIntoView({ block: 'start' }));
        await expect(elegida).toBeInViewport();
        await page.screenshot({ path: testInfo.outputPath(`${nombre}-seleccion.png`), animations: 'disabled' });
        await iniciarReevaluacion.click();
        await expect(confirmacion).toContainText('Voy a volver a evaluar 1 oferta');
        await expect(confirmacion).toContainText('puede generar llamadas pagas a la IA. No realiza scraping.');
        await expect(confirmacion.getByRole('button', { name: 'Confirmar reevaluación', exact: true })).toBeEnabled();
        await reevaluacion(page).evaluate(elemento => elemento.scrollIntoView({ block: 'start' }));
        await expect(confirmacion).toBeInViewport();
        await page.screenshot({ path: testInfo.outputPath(`${nombre}-confirmacion.png`), animations: 'disabled' });
        await sinEnvios();

        await confirmacion.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(confirmacion).toBeHidden();
        await verificarSeleccion();
        await verificarResultadoYSeguimiento();
        await sinEnvios();
        const contarLecturas = async () => (await registro.textContent() || '').match(/GET \/ofertas\/sincronizacion/g)?.length ?? 0;
        const lecturas = await contarLecturas();
        await page.getByRole('button', { name: 'Refrescar datos sintéticos' }).click();
        await expect.poll(contarLecturas).toBe(lecturas + 1);
        await expect(elegida).toBeEnabled();
        await expect(confirmacion).toBeHidden();
        await verificarResultadoYSeguimiento();
        await sinEnvios();

        await elegida.check();
        await verificarSeleccion();
        await iniciarReevaluacion.click();
        await confirmacion.getByRole('button', { name: 'Confirmar reevaluación', exact: true }).click();
        await expect(confirmacion).toBeHidden();
        expect(await escrituras(page)).toEqual([{ metodo: 'POST', ruta: '/evaluacion/ejecutar', cuerpo: { ids: [1001] } }]);
        expect(await metodosDeEscritura()).toEqual(['POST /evaluacion/ejecutar']);
        expect(redInesperada).toEqual([]);
    });
}

for (const ancho of [1440, 320]) {
    test(`#140: original y detalle independientes a ${ancho}px`, async ({ context, page }) => {
        const destino = 'https://example.invalid/ofertas/501';
        await context.route(destino, ruta => ruta.fulfill({ status: 200, body: 'Aviso simulado' }));
        await page.setViewportSize({ width: ancho, height: 900 });
        await iniciar(page, 'tabla=1&issue122=1');
        const postuladas = page.getByRole('button', { name: 'Mis postulaciones', exact: true });
        await postuladas.click();
        await filtrarAngular(page, ' 01');
        const oferta = ancho === 320 ? tarjetas(page) : filas(page);
        const detalle = page.getByRole('dialog');
        const abrirDetalle = oferta.getByRole('button', { name: 'Ver detalle de Angular junior 01', exact: true });
        const original = oferta.getByRole('link', { name: 'Ver original de Angular junior 01', exact: true });
        const seleccion = oferta.getByRole('checkbox');
        const seguimiento = oferta.getByRole('combobox');
        const registro = page.getByLabel('Llamadas simuladas');
        await expect(oferta.getByText('Sin evaluar', { exact: true })).toBeVisible();
        await expect(oferta.locator('.tag-estado')).toHaveText('Sin evaluar');
        await sinDesborde(page);
        await seleccion.check();
        await expect(seguimiento).toContainText('CV enviado');
        const llamadasAntes = await registro.textContent();
        const comprobarListado = async () => {
            await expect(detalle).toBeHidden();
            await expect(seleccion).toBeChecked();
            await expect(seguimiento).toContainText('CV enviado');
            await expect(buscar(page)).toHaveValue('Angular junior 01');
            await expect(postuladas).toHaveAttribute('aria-pressed', 'true');
            expect(await registro.textContent()).toBe(llamadasAntes);
            expect(await escrituras(page)).toEqual([]);
        };
        const comprobarPestana = async (activar: () => Promise<void>) => {
            const [nueva] = await Promise.all([context.waitForEvent('page'), activar()]);
            await expect(nueva).toHaveURL(destino);
            await expect(nueva.getByText('Aviso simulado')).toBeVisible();
            expect(await nueva.evaluate(() => window.opener)).toBeNull();
            await nueva.close();
            await comprobarListado();
        };
        await comprobarPestana(() => original.click());
        await abrirDetalle.focus();
        await page.keyboard.press('Tab');
        await expect(original).toBeFocused();
        await expect(original).toHaveCSS('outline-style', 'solid');
        await expect(original).toHaveCSS('outline-width', '2px');
        await page.keyboard.press('Space');
        expect(context.pages()).toEqual([page]);
        await comprobarListado();
        await comprobarPestana(() => original.press('Enter'));

        await abrirDetalle.click();
        await expect(detalle.getByRole('heading', { name: 'Angular junior 01', exact: true })).toBeVisible();
        await expect(detalle.getByRole('link', { name: 'Abrir oferta en página original' })).toHaveAttribute('href', destino);
        await expect(detalle.getByText('Evaluación sintética anterior: falta confirmar el horario.')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(abrirDetalle).toBeFocused();
        await comprobarListado();

        if (ancho === 320) {
            const banda = oferta.locator('.acciones-oferta');
            await banda.scrollIntoViewIfNeeded();
            const caja = (await banda.boundingBox())!;
            const enlace = (await original.boundingBox())!;
            const x = (enlace.x + enlace.width + caja.x + caja.width) / 2;
            expect(x).toBeGreaterThan(enlace.x + enlace.width);
            const y = enlace.y + enlace.height / 2;
            expect(await banda.evaluate((e, punto) => document.elementFromPoint(punto.x, punto.y) === e, { x, y })).toBe(true);
            await page.mouse.click(x, y);
            await expect(detalle.getByRole('heading', { name: 'Angular junior 01', exact: true })).toBeVisible();
            await page.keyboard.press('Escape');
            await comprobarListado();
        }
    });
}

for (const recorrido of ['tabla', 'tarjeta', 'detalle'] as const) {
    test.describe(`#166 · ${recorrido}`, () => {
        const movil = recorrido !== 'tabla';
        test.use({ viewport: movil ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: movil });

        test('mantiene el lugar al abrir, cancelar y guardar Postulación', async ({ page }, info) => {
            const titulo = 'Angular junior 16';
            await iniciar(page, 'tabla=1&demoraDetalle=900');
            await page.getByRole('button', { name: /^Aprobadas\b/ }).click();
            const oferta = (movil ? tarjetas(page) : filas(page)).filter({ hasText: titulo });
            await oferta.scrollIntoViewIfNeeded();
            const dialogo = page.getByRole('dialog');
            if (recorrido === 'detalle') {
                await oferta.getByRole('heading', { name: titulo, exact: true }).tap();
                await expect(dialogo.getByRole('heading', { name: titulo, exact: true })).toBeVisible();
            }
            const selector = recorrido === 'detalle'
                ? dialogo.getByRole('combobox', { name: 'Estado manual actual' })
                : oferta.getByRole('combobox');
            await selector.scrollIntoViewIfNeeded();
            const opcion = page.getByRole('option', { name: 'CV enviado', exact: true });
            const abrir = () => movil ? selector.tap() : selector.click();
            const posicion = () => page.evaluate(() => document.scrollingElement!.scrollTop);
            const antes = await posicion();
            expect(antes).toBeGreaterThan(500);
            const mismoLugar = async (momento: string, tolerancia = 4) => {
                const actual = await posicion();
                await info.attach(momento, { body: JSON.stringify({ antes, actual }), contentType: 'application/json' });
                expect(Math.abs(actual - antes), `${momento}: ${antes} → ${actual}`).toBeLessThanOrEqual(tolerancia);
            };

            await abrir();
            await expect(opcion).toBeVisible();
            await mismoLugar('abierto con puntero');
            expect(await escrituras(page)).toEqual([]);
            await abrir();
            await expect(opcion).toBeHidden();
            await expect(selector).toBeFocused();
            await mismoLugar('cerrado con puntero');
            expect(await escrituras(page)).toEqual([]);

            await selector.press('Space');
            await expect(opcion).toBeVisible();
            await mismoLugar('abierto con teclado');
            expect(await escrituras(page)).toEqual([]);
            await page.keyboard.press('Escape');
            await expect(opcion).toBeHidden();
            await expect(selector).toBeFocused();
            await mismoLugar('cancelado con teclado');
            expect(await escrituras(page)).toEqual([]);

            if (movil) {
                await abrir();
                await opcion.tap();
            } else {
                await selector.press('Space');
                await page.keyboard.press('ArrowDown');
                await page.keyboard.press('Enter');
            }
            await expect(page.getByText('Postulación actualizada: CV enviado', { exact: true })).toBeVisible();
            expect(await escrituras(page)).toEqual([
                { metodo: 'PATCH', ruta: '/ofertas/1016/postulacion', cuerpo: { estado_postulacion: 'cv_enviado' } },
            ]);
            await expect(dialogo).toBeHidden();
            await expect(oferta).toBeHidden();
            await mismoLugar('guardado', 220);
            const siguiente = (movil ? tarjetas(page) : filas(page)).filter({ hasText: 'Angular junior 17' });
            await expect.poll(() => siguiente.evaluate(elemento => elemento.contains(document.activeElement))).toBe(true);
        });
    });
}

for (const ancho of [390, 320]) {
    test(`tarjetas ${ancho}: selección, dropdown, teclado, modal Escape y página parcial`, async ({ page }) => {
        await page.setViewportSize({ width: ancho, height: 844 });
        await iniciar(page);
        await filtrarAngular(page);
        await expect(tarjetas(page)).toHaveCount(20);
        const tarjeta = tarjetas(page).first();
        const checkbox = tarjeta.getByRole('checkbox');
        await checkbox.focus();
        await checkbox.press('Space');
        await expect(checkbox).toBeChecked();
        await expect(page.getByRole('dialog')).toBeHidden();
        const seleccion = await tarjeta.locator('label').boundingBox();
        expect(seleccion!.width).toBeGreaterThanOrEqual(44);
        expect(seleccion!.height).toBeGreaterThanOrEqual(44);
        const selector = tarjeta.getByRole('combobox');
        await selector.focus();
        await selector.press('Space');
        await expect(page.getByRole('option', { name: 'CV enviado', exact: true })).toBeVisible();
        await expect(page.getByRole('dialog')).toBeHidden();
        const overlay = page.locator('.p-select-overlay:visible');
        expect(await overlay.evaluate(e => !e.closest('.card-oferta'))).toBe(true);
        const limites = await overlay.boundingBox();
        expect(limites!.x).toBeGreaterThanOrEqual(0);
        expect(limites!.x + limites!.width).toBeLessThanOrEqual(ancho);
        await page.keyboard.press('Escape');
        await expect(selector).toBeFocused();
        for (const tecla of ['Enter', 'Space']) {
            await tarjeta.focus();
            await tarjeta.press(tecla);
            await expect(page.getByRole('dialog')).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toBeHidden();
            await expect(tarjeta).toBeFocused();
        }
        await vista(page).getByRole('button', { name: 'Ir a página 3' }).click();
        await expect(barra(page)).toBeHidden();
        await expect(tarjetas(page)).toHaveCount(5);
        await seleccionPagina(page).check();
        await expect(barra(page)).toContainText('5 en esta página (de 6 seleccionadas)');
        await buscar(page).fill('Angular junior 01');
        await expect(tarjetas(page)).toHaveCount(1);
        await expect(barra(page)).toContainText('1 oferta seleccionada');
        await expect(vista(page).getByRole('navigation')).toHaveCount(0);
        await sinDesborde(page);
        expect(await escrituras(page)).toEqual([]);
    });
}

for (const ancho of [1440, 390]) {
    test(`refresco de puntaje retira selección fuera de página a ${ancho}px`, async ({ page }) => {
        await page.setViewportSize({ width: ancho, height: 844 });
        await iniciar(page, 'tabla=1&refrescoPuntaje');
        const prefijo = ancho === 390 ? 'Seleccionar en tarjeta' : 'Seleccionar';
        const primera = vista(page).getByRole('checkbox', { name: `${prefijo} Angular junior 01`, exact: true });
        const segunda = vista(page).getByRole('checkbox', { name: `${prefijo} Angular junior 02`, exact: true });
        await primera.check();
        await segunda.check();
        await expect(barra(page)).toContainText('2 ofertas seleccionadas');
        await reevaluacion(page).getByRole('button', { name: 'Volver a evaluar seleccionadas' }).click();
        const confirmacion = page.getByRole('region', { name: 'Confirmar reevaluación' });
        await expect(confirmacion).toContainText('2 ofertas');
        await destinoBulk(page);
        expect(await escrituras(page)).toEqual([]);

        await page.getByRole('button', { name: 'Refrescar datos sintéticos' }).click();
        await expect(primera).toHaveCount(0);
        await expect(segunda).toBeChecked();
        await expect(confirmacion).toBeHidden();
        await expect(barra(page)).toContainText('1 en esta página (de 2 seleccionadas)');
        expect(await escrituras(page)).toEqual([]);

        await barra(page).getByRole('button', { name: 'Aplicar acción masiva' }).click();
        await expect(page.getByText('Acción masiva guardada', { exact: true })).toBeVisible();
        if (ancho === 390) await vista(page).getByRole('button', { name: 'Ir a página 2' }).click();
        else await vista(page).locator('.p-paginator-next').click();
        await expect(primera).toBeVisible();
        await expect(primera).toBeChecked();
        expect(await escrituras(page)).toEqual([{ metodo: 'PATCH', ruta: '/ofertas/bulk/postulacion',
            cuerpo: { ids: [1002], estado_postulacion: 'cv_enviado' } }]);
    });
}

test('refresco mantiene IDs visibles seleccionados y reducción de resultados ajusta la última página móvil', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await iniciar(page);
    await filtrarAngular(page);
    await tarjetas(page).first().getByRole('checkbox').check();
    await expect(barra(page)).toContainText('1 oferta seleccionada');
    const registro = page.getByLabel('Llamadas simuladas');
    const lecturas = ((await registro.textContent()) || '').match(/GET \/ofertas\/sincronizacion/g)?.length || 0;
    await page.getByRole('button', { name: 'Refrescar datos sintéticos' }).click();
    await expect.poll(async () => ((await registro.textContent()) || '').match(/GET \/ofertas\/sincronizacion/g)?.length || 0).toBe(lecturas + 1);
    await expect(barra(page)).toContainText('1 oferta seleccionada');
    await expect(tarjetas(page).first().getByRole('checkbox')).toBeChecked();
    await vista(page).getByRole('button', { name: 'Ir a página 3' }).click();
    await expect(tarjetas(page)).toHaveCount(5);
    await seleccionPagina(page).check();
    await page.getByRole('button', { name: 'Reducir datos sintéticos a 15' }).click();
    await expect(tarjetas(page)).toHaveCount(15);
    await expect(barra(page)).toContainText('1 oferta seleccionada');
    await expect(vista(page).getByRole('navigation')).toHaveCount(0);
    expect(await escrituras(page)).toEqual([]);
});

test('tabla abre detalle issue50 y Escape devuelve foco sin escrituras', async ({ page }) => {
    await iniciar(page);
    await buscar(page).fill('Angular junior 01');
    const abrir = vista(page).getByRole('button', { name: 'Ver detalle de Angular junior 01', exact: true });
    await abrir.click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Angular junior 01' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(abrir).toBeFocused();
    expect(await escrituras(page)).toEqual([]);
});

for (const [ancho, alto] of [[1440,900], [1024,768], [768,900], [390,844], [320,844]]) {
    for (const tema of ['claro', 'oscuro']) {
        test(`matriz extrema ${ancho} ${tema}: texto íntegro, sin overflow de página y controles visibles`, async ({ page }, testInfo) => {
            await page.setViewportSize({ width: ancho, height: alto });
            await iniciar(page, `tabla=1&tema=${tema}`);
            await buscar(page).fill('Frontend sintética');
            const oferta = ancho <= 768 ? tarjetas(page) : filas(page);
            await expect(oferta).toHaveCount(1);
            await expect(oferta).toContainText('AccesibilidadSinEspacios'.repeat(12));
            await expect(oferta).toContainText('NombreCorporativoExtenso'.repeat(10));
            await sinDesborde(page);
            if (ancho > 768) {
                const scroll = vista(page).locator('.p-datatable-table-container');
                expect(await scroll.evaluate(e => getComputedStyle(e).overflowX)).toBe('auto');
                if (ancho === 1440) {
                    expect(await scroll.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
                }
                await vista(page).getByRole('button', { name: /^Ver detalle/ }).scrollIntoViewIfNeeded();
                await expect(vista(page).getByRole('button', { name: /^Ver detalle/ })).toBeInViewport();
            } else {
                const caja = await oferta.boundingBox();
                expect(caja!.x).toBeGreaterThanOrEqual(0);
                expect(caja!.x + caja!.width).toBeLessThanOrEqual(ancho);
            }
            const acciones = oferta.getByRole('button', { name: /^Ver detalle/ })
                .or(oferta.getByRole('link', { name: /^Ver original/ }));
            await expect(acciones).toHaveCount(2);
            const cajas = [];
            for (const accion of await acciones.all()) {
                await accion.scrollIntoViewIfNeeded();
                await expect(accion).toBeInViewport();
                const caja = (await accion.boundingBox())!;
                expect(caja.width).toBeGreaterThanOrEqual(44);
                expect(caja.height).toBeGreaterThanOrEqual(44);
                cajas.push(caja);
            }
            const [detalle, original] = cajas;
            if (ancho === 1440 || ancho === 320) {
                expect(original.x).toBeGreaterThanOrEqual(detalle.x + detalle.width);
            } else {
                expect(detalle.x + detalle.width <= original.x || detalle.y + detalle.height <= original.y).toBe(true);
            }
            if (ancho === 1440) {
                const fuente = await page.addStyleTag({ content: '.acciones-oferta { --font-body: "DejaVu Sans", sans-serif; }' });
                const [detalleFallback, originalFallback] = await Promise.all((await acciones.all()).map(accion => accion.boundingBox()));
                expect(originalFallback!.x).toBeGreaterThanOrEqual(detalleFallback!.x + detalleFallback!.width);
                await fuente.evaluate(estilo => estilo.remove());
            }
            const captura = testInfo.outputPath(`matriz-extremos-${ancho}-${tema}.png`);
            await page.screenshot({ path: captura, fullPage: true, animations: 'disabled' });
            await testInfo.attach(`matriz-extremos-${ancho}-${tema}`, { path: captura, contentType: 'image/png' });
            expect(testInfo.attachments).toContainEqual(expect.objectContaining({ name: `matriz-extremos-${ancho}-${tema}`, contentType: 'image/png', path: expect.stringContaining(testInfo.outputDir) }));
            expect(await escrituras(page)).toEqual([]);
        });
    }
}

for (const ancho of [1440, 1024]) {
    for (const tema of ['claro', 'oscuro']) {
        test(`B-01 seguimiento íntegro ${ancho} ${tema}`, async ({ page }, testInfo) => {
            await page.setViewportSize({ width: ancho, height: ancho === 1440 ? 900 : 768 });
            await iniciar(page, `tabla=1&tema=${tema}`);
            const mediciones = [];
            for (const [estado, ambito, titulo, etiqueta] of [
                ['no_postulado', 'Ofertas', 'Angular junior 01', 'No postulado'],
                ['cv_enviado', 'Mis postulaciones', 'Caso postulada', 'CV enviado'],
                ['en_proceso', 'Mis postulaciones', 'Caso en proceso', 'En proceso'],
                ['descartada', 'Descartadas manualmente', 'Caso descartada', 'Descartada'],
            ] as const) {
                await page.getByRole('button', { name: ambito, exact: true }).click();
                await buscar(page).fill(titulo);
                await expect(filas(page)).toHaveCount(1);
                const label = filas(page).locator('.columna-postulacion .p-select-label');
                await expect(label).toHaveText(etiqueta);
                await label.scrollIntoViewIfNeeded();
                await expect(label).toBeInViewport();
                await page.evaluate(() => document.fonts.ready);
                const medida = await label.evaluate(e => ({
                    texto: e.textContent?.trim(), clientWidth: e.clientWidth, scrollWidth: e.scrollWidth,
                    fuente: getComputedStyle(e).fontSize,
                }));
                const scroll = await vista(page).locator('.p-datatable-table-container').evaluate(e => ({
                    clientWidth: e.clientWidth, scrollWidth: e.scrollWidth, overflowX: getComputedStyle(e).overflowX,
                    pagina: document.documentElement.scrollWidth, viewport: innerWidth,
                    cuerpo: document.body.scrollWidth,
                }));
                mediciones.push({ ancho, tema, estado, ...medida, tabla: scroll });
                const captura = testInfo.outputPath(`B01-${ancho}-${tema}-${estado}.png`);
                await page.screenshot({ path: captura, fullPage: true, animations: 'disabled' });
                await testInfo.attach(`B01-${ancho}-${tema}-${estado}`, { path: captura, contentType: 'image/png' });
                expect.soft(medida.scrollWidth, `${estado}: etiqueta completa`).toBeLessThanOrEqual(medida.clientWidth);
                expect.soft(scroll.pagina).toBeLessThanOrEqual(scroll.viewport);
                expect.soft(scroll.cuerpo).toBeLessThanOrEqual(scroll.viewport);
                expect.soft(scroll.overflowX).toBe('auto');
                if (ancho === 1024) expect.soft(scroll.scrollWidth).toBeGreaterThan(scroll.clientWidth);
            }
            await testInfo.attach('B01-mediciones', { body: JSON.stringify(mediciones, null, 2), contentType: 'application/json' });
            console.log(`B01 ${JSON.stringify(mediciones)}`);
            expect(await escrituras(page)).toEqual([]);
        });
    }
}

for (const [estado, filtro, texto, porcentaje] of [
    ['pendiente', /^Sin evaluar/i, 'Sin evaluar', false],
    ['error', /^Con fallo técnico/i, 'Fallo técnico', false],
    ['desactualizada', /^Sin evaluar/i, 'Reevaluación solicitada', false],
    ['reevaluacion-fallida', /^Con fallo técnico/i, 'Resultado anterior conservado', true],
    ['historica', /^Sin evaluar/i, 'Sin evaluar', false],
    ['rechazada', /^Rechazadas/i, 'Rechazada', true],
] as const) {
    test(`estado ${estado}: diferencia evaluación de seguimiento`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await iniciar(page);
        await page.getByRole('button', { name: filtro }).click();
        await buscar(page).fill(`Caso ${estado}`);
        const tarjeta = tarjetas(page);
        await expect(tarjeta).toHaveCount(1);
        await expect(tarjeta).toContainText(texto);
        if (estado === 'desactualizada') await expect(tarjeta).not.toContainText('Pendiente de evaluación');
        await expect(tarjeta.locator('.card-oferta__match')).toHaveCount(porcentaje ? 1 : 0);
        if (estado === 'rechazada') await expect(tarjeta.locator('.card-oferta__match')).not.toHaveAttribute('data-nivel', /.+/);
        if (estado === 'error' || estado === 'reevaluacion-fallida') {
            await tarjeta.locator('summary').click();
            await expect(tarjeta.locator('details')).toHaveAttribute('open', '');
            await expect(page.getByRole('dialog')).toBeHidden();
        }
        expect(await escrituras(page)).toEqual([]);
    });
}

test('vacío global, categoría sin ofertas, filtro sin coincidencias, carga y error técnico', async ({ page }) => {
    await iniciar(page, 'estado=vacio');
    await expect(vista(page)).toContainText('No hay ofertas guardadas');
    await iniciar(page, 'detalle=aprobada');
    await page.getByRole('button', { name: 'Mis postulaciones', exact: true }).click();
    await expect(vista(page)).toContainText('Esta categoría no tiene ofertas disponibles');
    await page.getByRole('button', { name: 'Ofertas', exact: true }).click();
    await page.getByRole('button', { name: /^Rechazadas/i }).click();
    await expect(vista(page)).toContainText('No hay ofertas que coincidan con los filtros actuales');
    await page.getByRole('button', { name: /^Aprobadas/i }).click();
    await buscar(page).fill('No coincide');
    await expect(vista(page)).toContainText('No hay ofertas que coincidan');
    await vista(page).getByRole('button', { name: 'Limpiar filtros' }).click();
    await expect(filas(page)).toHaveCount(2);
    await iniciar(page, 'estado=cargando');
    await expect(page.getByText('Estado de sincronización: en_progreso.', { exact: true })).toBeVisible();
    await iniciar(page, 'estado=error');
    await expect(page.getByRole('alert').filter({ hasText: /sincronización/ })).toBeVisible();
    expect(await escrituras(page)).toEqual([]);
});
