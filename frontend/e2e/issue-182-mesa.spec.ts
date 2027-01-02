import { expect, test } from '@playwright/test';
import { abrirFiltrosMesa, abrirLateralMesa, abrirPanelMesa, cerrarFiltrosMesa, cerrarLateralMesa, esperarSincronizadoMesa } from './mesa-interacciones';

const consulta = '/?mesa=1&tabla=1&issue180=1';
const fecha = new Date('2026-10-19T12:00:00.000Z');

test.beforeEach(async ({ context }) => {
    await context.route('**/*', ruta => {
        const url = new URL(ruta.request().url());
        return url.origin === 'http://127.0.0.1:4350' && !url.pathname.startsWith('/api')
            ? ruta.continue() : ruta.abort();
    });
});

test('mesa: el detalle de sincronización no desplaza los controles de la barra fija', async ({ page }) => {
    await page.goto(consulta);
    const sincronizacion = page.getByRole('main').locator('.mesa-sincronizacion');
    const detalle = sincronizacion.locator('summary').filter({ hasText: 'Sincronizado' });
    const tema = page.getByRole('button', { name: 'Cambiar tema visual' });
    for (const width of [320, 601, 768, 1220]) {
        await page.setViewportSize({ width, height: 844 });
        const cajaTema = await tema.boundingBox();
        await detalle.focus();
        await page.keyboard.press('Enter');
        await expect(sincronizacion.getByText(/^Fecha de corte:/)).toBeInViewport({ ratio: 1 });
        await expect(detalle).toBeInViewport({ ratio: 1 });
        await expect(sincronizacion.getByText('Sincronizado', { exact: true })).toBeInViewport({ ratio: 1 });
        expect(await tema.boundingBox()).toEqual(cajaTema);
        await page.keyboard.press('Enter');
        await expect(detalle).toBeFocused();
    }
});

test('mesa: lateral y lista cambian juntos con sus controles y conservan el foco', async ({ page }) => {
    await page.setViewportSize({ width: 1221, height: 900 });
    await page.goto(consulta);
    const lateral = page.getByRole('navigation', { name: 'Navegación principal' });
    const menu = page.getByRole('button', { name: 'Abrir menú de navegación' });
    await expect(lateral).toBeVisible();
    await expect(menu).toBeHidden();
    await lateral.getByRole('link', { name: 'Dashboard' }).focus();

    await page.setViewportSize({ width: 1220, height: 900 });
    await expect(lateral).toBeHidden();
    await expect(menu).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Menú de navegación' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();

    await page.setViewportSize({ width: 991, height: 900 });
    const tabla = page.locator('.vista-desktop');
    await expect(tabla).toBeVisible();
    await expect(tabla.getByRole('button', { name: /detalle/i }).first()).toBeVisible();
    await tabla.getByRole('button', { name: /detalle/i }).first().focus();
    await page.setViewportSize({ width: 990, height: 900 });
    await expect(tabla).toBeHidden();
    await expect(page.locator('.vista-mobile')).toBeVisible();
    await expect(page.getByRole('textbox', { name: /buscar/i })).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(990);
});

for (const width of [1440, 390, 320]) {
    test(`mesa ${width}: tres operaciones visibles sin abrir navegación ni Más operaciones`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
        await page.goto(consulta);
        const acciones = page.locator('.indice-op');
        const extraer = acciones.getByRole('button', { name: 'Extraer ofertas', exact: true });
        const evaluar = acciones.getByRole('button', { name: 'Evaluar pendientes', exact: true });
        const ciclo = acciones.getByRole('button', { name: 'Realizar ciclo completo', exact: true });
        for (const boton of [extraer, evaluar, ciclo]) {
            await expect(boton).toBeInViewport({ ratio: 1 });
            await expect(boton).toBeEnabled();
            expect((await boton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        }
        expect((await extraer.boundingBox())!.y).toEqual((await evaluar.boundingBox())!.y);
        const lateral = await abrirLateralMesa(page);
        await expect(lateral.getByRole('button', { name: 'Extraer ofertas', exact: true })).toHaveCount(0);
        await cerrarLateralMesa(page);
        const panel = await abrirPanelMesa(page, 'Más operaciones');
        await expect(panel.getByRole('button', { name: /Evaluar pendientes/ })).toHaveCount(0);
        await expect(panel.getByRole('button', { name: /Tanda Computrabajo/ })).toHaveCount(0);
        await expect(panel.getByRole('button', { name: /Ejecutar todo/ })).toHaveCount(0);
    });
}

test('mesa: ciclo modal bloquea el fondo y devuelve el foco al terminar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.install({ time: fecha });
    await page.clock.pauseAt(new Date(fecha.getTime() + 60000));
    await page.goto(consulta + '&ciclo=cero');
    const panel = await abrirPanelMesa(page, 'Realizar ciclo completo');
    await panel.getByRole('button', { name: 'Seleccionar todas', exact: true }).click();
    await panel.getByRole('button', { name: 'Confirmar ciclo completo', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Ciclo completo en progreso' });
    await expect(panel).toBeHidden();
    await expect(modal).toBeVisible();
    for (const tecla of ['Tab', 'Shift+Tab', 'Escape']) {
        await page.keyboard.press(tecla);
        expect(await modal.evaluate(el => el.contains(document.activeElement))).toBe(true);
    }
    await page.clock.fastForward(501);
    await page.clock.fastForward(2000);
    await expect(modal).toContainText('Avance ponderado');
    await page.clock.fastForward(2000);
    await page.clock.fastForward(2000);
    await expect(modal).toContainText('Preparando evaluación…');
    await page.clock.fastForward(2000);
    await expect(modal).toContainText('No hay ofertas pendientes');
    await page.clock.fastForward(1201);
    await expect(modal).toBeHidden();
    await expect(page.getByRole('button', { name: 'Realizar ciclo completo', exact: true })).toBeFocused();
});

test('mesa: al confirmar una selección móvil, el envío recibe foco y queda a la vista', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.clock.setFixedTime(fecha);
    await page.goto(consulta + '&demoraDetalle=10000');
    await page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' }).click();
    await page.getByRole('checkbox', { name: /Seleccionar en tarjeta Angular · 25/ }).check();
    await page.getByRole('button', { name: 'Volver a evaluar seleccionadas' }).click();
    const confirmacion = page.getByRole('dialog', { name: 'Confirmar reevaluación' });
    await expect(confirmacion).toContainText('IDs elegidos: 1801');
    await confirmacion.getByRole('button', { name: 'Confirmar reevaluación' }).click();
    await expect(confirmacion).toBeHidden();
    const avance = page.getByRole('group', { name: 'Evaluación en curso' });
    await expect(avance).toBeFocused();
    await expect(avance).toBeInViewport({ ratio: 1 });
    await expect(avance).toHaveText('Enviando solicitud de evaluación…');
});

for (const [ancho, cierre] of [[1440, 'completado'], [390, 'cancelado'], [320, 'error'], [390, 'otro control']] as const) {
    test(`mesa: foco tras el cierre de evaluación (${cierre}) a ${ancho} px`, async ({ page }) => {
        await page.setViewportSize({ width: ancho, height: ancho === 1440 ? 900 : 844 });
        await page.clock.install({ time: fecha });
        await page.goto((cierre === 'completado' ? consulta : '/?mesa=1&tabla=1&fuentes213=1') + '&focoCierreEvaluacion=1');
        const evaluar = page.getByRole('button', { name: 'Evaluar pendientes', exact: true });
        const extraer = page.getByRole('button', { name: 'Extraer ofertas', exact: true });
        const avance = page.getByRole('group', { name: 'Evaluación en curso' });
        if (cierre === 'completado') {
            await page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' }).click();
            await page.getByRole('checkbox', { name: 'Seleccionar Angular · 25', exact: true }).check();
            await page.getByRole('button', { name: 'Volver a evaluar seleccionadas' }).click();
            const confirmacion = page.getByRole('dialog', { name: 'Confirmar reevaluación' });
            await expect(confirmacion).toContainText('IDs elegidos: 1801');
            await confirmacion.getByRole('button', { name: 'Confirmar reevaluación' }).click();
            await expect(confirmacion).toBeHidden();
        } else {
            await evaluar.focus();
            await page.keyboard.press('Enter');
            const dialogoEvaluar = page.getByRole('dialog', { name: 'Evaluar pendientes', exact: true });
            await dialogoEvaluar.getByRole('button', { name: 'Confirmar evaluación', exact: true }).click();
        }
        await expect(avance).toBeFocused();
        await page.clock.fastForward(2000);
        await expect(avance.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
        if (cierre === 'cancelado') {
            const cancelar = avance.getByRole('button', { name: 'Cancelar evaluación en progreso' });
            await cancelar.focus();
            await page.keyboard.press('Enter');
            await expect(cancelar).toBeFocused();
            await expect(avance).toBeVisible();
        } else if (cierre === 'otro control') {
            const otro = page.getByRole('button', { name: 'Más operaciones', exact: true });
            await otro.focus();
            await expect(otro).toBeFocused();
        }
        await page.evaluate(estado => sessionStorage.setItem('fixture:cierre-evaluacion', estado),
            cierre === 'otro control' ? 'completado' : cierre);
        await page.clock.fastForward(2000);
        await expect(avance).toHaveCount(0);
        const destino = cierre === 'otro control' ? page.getByRole('button', { name: 'Más operaciones', exact: true }) : evaluar;
        await expect(destino).toBeEnabled();
        await expect(destino).toBeFocused();
        await expect(destino).toBeInViewport({ ratio: 1 });
    });
}

test('mesa: mantiene la evaluación al cerrar Más operaciones sin duplicar progreso', async ({ page }) => {
    await page.goto('/?mesa=1&estado=cargando');
    const avance = page.getByRole('progressbar', { name: 'Progreso de evaluación' });
    await expect(avance).toHaveAttribute('aria-valuenow', '50');
    const panel = await abrirPanelMesa(page, 'Más operaciones');
    await expect(page.getByRole('button', { name: 'Realizar ciclo completo', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(avance).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Cancelar evaluación en progreso' })).toHaveText('Cancelar');
    await expect(avance).toHaveAttribute('aria-valuenow', '50');
    await expect(page.getByRole('button', { name: 'Más operaciones', exact: true })).toBeFocused();
});

test('mesa: iconos semánticos en ambos temas y selección no basada sólo en color', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(consulta);
    const botones = page.locator('.indice-states button[data-indice-filter]');
    await expect(botones).toHaveCount(5);
    for (const tema of ['claro', 'oscuro']) {
        if (tema === 'oscuro') await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
        const colores = tema === 'claro'
            ? ['rgb(52, 68, 84)', 'rgb(7, 84, 59)', 'rgb(142, 38, 39)', 'rgb(80, 89, 98)', 'rgb(118, 36, 65)']
            : ['rgb(213, 223, 232)', 'rgb(163, 215, 182)', 'rgb(239, 169, 165)', 'rgb(193, 200, 208)', 'rgb(238, 166, 186)'];
        for (const [i, color] of colores.entries()) await expect(botones.nth(i).locator('i')).toHaveCSS('color', color);
        await botones.nth(1).click();
        await expect(botones.nth(1)).toHaveAttribute('aria-pressed', 'true');
        await expect(botones.nth(1)).toHaveCSS('font-weight', '750');
        await expect(botones.nth(1)).toHaveCSS('box-shadow', /inset/);
        await botones.nth(1).click();
    }
});

for (const [width, height] of [[1440, 900], [390, 844], [320, 844], [768, 900], [1024, 900], [1280, 900]]) {
    test(`mesa ${width}×${height}: consulta única en ambos temas`, async ({ page }, info) => {
        await page.setViewportSize({ width, height });
        await page.clock.setFixedTime(fecha);
        await page.goto(consulta + '&composicion=1');
        // Compruebo el reflujo con la reserva histórica sin imponerla al diseño real.
        if (width === 1440) {
            const reserva = await page.addStyleTag({ content: '.dashboard--mesa .indice-title .dashboard-titulo { min-inline-size: 540px; }' });
            const titulo = page.locator('.dashboard-titulo');
            await expect(titulo).toHaveCSS('min-inline-size', '540px');
            const extraer = page.getByRole('button', { name: 'Extraer ofertas', exact: true });
            await expect(extraer).toBeInViewport({ ratio: 1 });
            const a = (await titulo.boundingBox())!;
            const b = (await extraer.boundingBox())!;
            expect(a.x + a.width <= b.x || a.y + a.height <= b.y).toBe(true);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
            await reserva.evaluate(el => el.remove());
        }
        const buscador = page.getByRole('textbox', { name: /buscar ofertas/i });
        const vista = page.locator('.vista-desktop:visible, .vista-mobile:visible');
        const filas = vista.locator('tbody > tr, article');
        await expect(filas).toHaveCount(9);
        await esperarSincronizadoMesa(page);
        await expect(buscador).toHaveCount(1);
        await expect(page.getByRole('combobox', { name: 'Filtrar por plataforma' })).toHaveCount(1);
        await expect(page.locator('app-panel-control')).toHaveCount(1);
        await page.keyboard.press('Tab');
        await expect(page.getByRole('link', { name: 'Saltar a la búsqueda' })).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(buscador).toBeFocused();

        const cabecera = vista.locator(width > 990 ? 'thead th' : '.mesa-lista-cabecera').first();
        await expect.poll(() => page.evaluate(async () => {
            const fuentes = await Promise.all([
                document.fonts.load('700 16px Inter'),
                document.fonts.load('700 16px "JetBrains Mono"'),
            ]);
            return fuentes.map(caras => caras.some(cara => cara.status === 'loaded'));
        })).toEqual([true, true]);
        for (const tema of ['claro', 'oscuro']) {
            if (tema === 'oscuro') await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
            await expect(cabecera).toHaveCSS('background-color', tema === 'claro' ? 'rgb(22, 22, 22)' : 'rgb(35, 40, 46)');
            await expect(page.locator('body')).toHaveCSS('background-color', tema === 'claro' ? 'rgb(255, 255, 255)' : 'rgb(20, 22, 25)');
            const geometria = await filas.evaluateAll(elementos => elementos.map(fila => {
                const titulo = fila.querySelector('.titulo-texto, .card-oferta__titulo')!;
                const estado = fila.querySelector('.tag-estado')!;
                const icono = estado.querySelector('i')!.getBoundingClientRect();
                const texto = document.createRange();
                texto.selectNodeContents(estado.lastChild!);
                const linea = texto.getClientRects()[0];
                const marco = getComputedStyle(fila.querySelector('.columna-estado') ?? fila);
                return {
                    fuente: getComputedStyle(titulo).fontFamily,
                    etiqueta: getComputedStyle(estado).fontFamily,
                    radio: getComputedStyle(estado).borderRadius,
                    espacio: linea.left - icono.right,
                    bordes: [marco.borderRightWidth, marco.borderBottomWidth],
                };
            }));
            for (const fila of geometria) {
                expect(fila.fuente).toContain('Inter');
                expect(fila.etiqueta).toContain('Inter');
                expect(fila.radio).toBe('2px');
                expect(fila.espacio).toBe(5);
                expect(fila.bordes[0]).toBe(width > 990 ? '0px' : '1px');
                expect(fila.bordes[1]).toBe('1px');
            }
            const { clientWidth, scrollWidth } = await page.evaluate(() => ({
                clientWidth: document.documentElement.clientWidth,
                scrollWidth: document.documentElement.scrollWidth,
            }));
            expect(scrollWidth).toBe(clientWidth);
            if (width === 1440 || width === 390) {
                const caja = (await cabecera.boundingBox())!;
                const contexto = (await page.getByRole('button', { name: 'Más operaciones', exact: true }).boundingBox())!;
                expect(caja.y).toBeGreaterThan(contexto.y + contexto.height);
            }
            if (width === 1440) {
                const celda = filas.first().locator('td.columna-titulo');
                await expect(celda).toHaveCSS('padding-top', '8px');
                await expect(celda).toHaveCSS('padding-bottom', '8px');
                await expect(filas.first()).toBeInViewport({ ratio: 1 });
                await filas.last().scrollIntoViewIfNeeded();
                await expect(filas.last()).toBeInViewport({ ratio: 1 });
                await page.evaluate(() => window.scrollTo(0, 0));
            }
            await page.screenshot({ path: info.outputPath(`mesa-${width}-${tema}.png`), animations: 'disabled' });
        }
    });
}

test('mesa móvil: filtros, plataforma y paneles no duplican controles ni pierden el foco al cerrar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(fecha);
    await page.goto(consulta);
    const filtros = page.getByRole('button', { name: 'Filtros', exact: true });
    const menu = page.getByRole('dialog', { name: 'Menú de navegación' });
    await filtros.focus();
    await page.keyboard.press('Enter');
    await expect(filtros).toHaveAttribute('aria-expanded', 'true');
    await expect(menu).toBeHidden();
    const grupo = page.getByRole('main').getByRole('group', { name: 'Filtros de evaluación', exact: true });
    await expect(grupo).toBeVisible();
    await expect(grupo.getByRole('button'))
        .toHaveText(['Todas 9', 'Aprobadas 1', 'Rechazadas 2', 'Sin evaluar 3', 'Con fallo técnico 4']);
    await grupo.getByRole('button', { name: 'Aprobadas 1' }).click();
    await filtros.focus();
    await page.keyboard.press('Escape');
    await expect(filtros).toHaveAttribute('aria-expanded', 'false');
    await expect(grupo).toBeVisible();
    await expect(filtros).toBeFocused();
    await expect(page.locator('.vista-mobile article')).toHaveCount(1);

    const selector = page.getByRole('combobox', { name: 'Filtrar por plataforma' });
    await selector.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('option', { name: 'Computrabajo' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(selector).toBeFocused();

    const instancia = await page.locator('app-panel-control').elementHandle();
    for (const nombre of ['Más operaciones', 'Extraer ofertas'] as const) {
        const origen = page.getByRole('main').getByRole('button', { name: nombre, exact: true });
        await abrirPanelMesa(page, nombre);
        const dialogo = page.getByRole('dialog', { name: nombre, exact: true });
        await expect(dialogo).toBeVisible();
        await expect(menu).toBeHidden();
        await page.keyboard.press('Escape');
        await expect(dialogo).toBeHidden();
        await expect(origen).toBeFocused();
        expect(await instancia?.evaluate(elemento => elemento === document.querySelector('app-panel-control'))).toBe(true);
    }

    await filtros.click();
    await page.getByRole('main').getByRole('button', { name: 'Revisar fallos', exact: true }).click();
    const revision = page.getByRole('region', { name: 'Selección para reevaluación', exact: true });
    await expect(revision.getByRole('heading', { name: 'Seleccionar ofertas para reevaluar', exact: true })).toBeFocused();
    await revision.getByRole('checkbox', { name: /Seleccionar en tarjeta Angular · 25/ }).check();
    const preparar = revision.getByRole('button', { name: 'Volver a evaluar seleccionadas' });
    await preparar.click();
    const confirmacion = page.getByRole('dialog', { name: 'Confirmar reevaluación', exact: true });
    await expect(confirmacion.getByText('IDs elegidos: 1801', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(confirmacion).toBeHidden();
    await expect(preparar).toBeFocused();
    await page.getByRole('button', { name: 'Volver a las ofertas agrupadas' }).click();
    await expect(page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' })).toBeFocused();
});

for (const [width, height] of [[1440, 900], [390, 844]]) {
    test(`mesa: navega las rutas existentes con el shell a ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.goto(consulta + '&rutas=1');
        const lateral = page.getByRole('navigation', { name: 'Navegación principal' });
        const abrirMenu = page.getByRole('button', { name: 'Abrir menú de navegación' });
        const menu = page.getByRole('dialog', { name: 'Menú de navegación' });
        const seguir = async (nombre: string) => {
            if (width === 390) await abrirMenu.click();
            await (width === 390 ? menu : lateral).getByRole('link', { name: nombre, exact: true }).click();
        };
        await expect(page.getByRole('textbox', { name: /buscar ofertas/i })).toBeVisible();
        await Promise.all([page.waitForURL(/\/cv$/, { timeout: 5000 }), seguir('MI CV')]);
        const tituloCv = page.getByRole('heading', { name: 'Preparar mi CV' });
        await expect(tituloCv).toBeVisible();
        await expect(tituloCv).toHaveCSS('font-family', 'Inter, system-ui, sans-serif');
        await Promise.all([
            page.waitForURL(/\/preferencias$/, { timeout: 5000 }),
            page.getByRole('link', { name: /volver a preferencias/i }).click(),
        ]);
        await expect(page.getByRole('heading', { name: 'Preferencias de búsqueda' })).toBeVisible();
        await seguir('DASHBOARD');
        await expect(page.getByRole('textbox', { name: /buscar ofertas/i })).toBeVisible();
        await expect(page.locator('app-panel-control')).toHaveCount(1);

        await page.goto('/login?mesa=1&rutas=1');
        await expect(page.getByRole('button', { name: 'Continuar con Google' })).toBeVisible();
        await expect(lateral).toHaveCount(0);
        await expect(menu).toHaveCount(0);
        await expect(page.locator('app-panel-control')).toHaveCount(0);
    });
}

for (const [width, height] of [[1440, 900], [390, 844]]) {
    test(`mesa: controles usados por los recorridos de integración a ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.goto(consulta + '&retenerExtraccion=1');
        await esperarSincronizadoMesa(page);
        if (width === 1440) {
            await expect(page.getByRole('status', { name: 'Total general', exact: true })).toHaveText('10');
        } else {
            await expect(page.getByText('Total general 10', { exact: true })).toBeVisible();
        }

        const filtro = (await abrirFiltrosMesa(page)).getByRole('button', { name: 'Aprobadas 1', exact: true });
        await filtro.click();
        await expect(filtro).toHaveAttribute('aria-pressed', 'true');
        await cerrarFiltrosMesa(page);
        const vista = page.locator('.vista-desktop:visible, .vista-mobile:visible');
        await expect(vista.getByRole('button', { name: /ver detalle de Angular · 25/i })).toHaveCount(1);

        const diagnosticos = await abrirPanelMesa(page, 'Diagnósticos');
        await diagnosticos.getByText('Configuración efectiva de búsquedas', { exact: true }).click();
        await expect(diagnosticos.getByRole('button', { name: 'Actualizar configuración guardada' })).toBeVisible();
        await expect(diagnosticos.getByText('Resultados e historial', { exact: true })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(diagnosticos).toBeHidden();

        const extraccion = await abrirPanelMesa(page, 'Extraer ofertas');
        await extraccion.locator('input[value="linkedin"]').check();
        const extraer = extraccion.getByRole('button', { name: 'Confirmar extracción', exact: true });
        await expect(extraer).toBeEnabled();
        await extraer.click();
        await expect(extraccion).toBeHidden();
        const progreso = page.getByRole('dialog', { name: 'Carga en progreso' });
        await expect(progreso).toBeVisible();
        await expect(progreso).toHaveAttribute('aria-modal', 'true');
        const urlAntesDeLiberar = page.url();
        for (const tecla of ['Tab', 'Shift+Tab', 'Enter', 'Escape']) {
            await page.keyboard.press(tecla);
            await expect.poll(() => progreso.evaluate(elemento => elemento.contains(document.activeElement))).toBe(true);
            await expect(page).toHaveURL(urlAntesDeLiberar);
            await expect(page.locator('app-panel-control')).toHaveCount(1);
        }
        const lanzarOtra = width === 390 ? page.getByRole('button', { name: 'Abrir menú de navegación' })
            : page.getByRole('button', { name: 'Más operaciones', exact: true });
        const bloqueado = await lanzarOtra.evaluate(elemento => {
            const caja = elemento.getBoundingClientRect();
            return Boolean(document.elementFromPoint(caja.left + caja.width / 2, caja.top + caja.height / 2)
                ?.closest('[aria-label="Carga en progreso"]'));
        });
        expect(bloqueado).toBe(true);
        await page.evaluate(() => window.dispatchEvent(new Event('fixture:liberar-extraccion')));
        await expect(progreso).toBeHidden();
        const origenExtraccion = page.getByRole('button', { name: 'Extraer ofertas', exact: true });
        await expect(origenExtraccion).toBeFocused();
        const cicloRecuperado = await abrirPanelMesa(page, 'Realizar ciclo completo');
        await cicloRecuperado.locator('input[value="linkedin"]').check();
        await expect(cicloRecuperado.getByRole('button', { name: 'Confirmar ciclo completo', exact: true })).toBeEnabled();
        await page.keyboard.press('Escape');
        await expect(cicloRecuperado).toBeHidden();
        await abrirPanelMesa(page, 'Extraer ofertas');
        await expect(extraer).toBeDisabled();
    });
}

for (const sinVecino of [false, true]) {
    test(`mesa móvil: al mover la oferta desde su ficha, enfoco ${sinVecino ? 'el buscador' : 'el detalle vecino'}`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.clock.setFixedTime(fecha);
        await page.goto(consulta);
        const buscador = page.getByRole('textbox', { name: /buscar ofertas/i });
        if (sinVecino) await buscador.fill('Angular · 25');
        const disparador = page.locator('.vista-mobile').getByRole('button', { name: 'Ver detalle de Angular · 25', exact: true });
        await disparador.click();
        const ficha = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Angular · 25', exact: true }) });
        const estado = ficha.getByRole('combobox', { name: 'Estado manual actual', exact: true });
        await expect(ficha.getByRole('link', { name: 'Abrir oferta en página original' })).toBeFocused();
        // PrimeNG cierra las opciones si el diálogo todavía se está desplazando.
        await estado.evaluate(async control => {
            const contenido = control.closest<HTMLElement>('.p-dialog-content');
            if (!contenido) throw new Error('Falta el contenedor desplazable de la ficha');
            const anterior = contenido.scrollTop;
            control.scrollIntoView({ block: 'center', behavior: 'instant' });
            if (contenido.scrollTop !== anterior) {
                await new Promise<void>(resolver => contenido.addEventListener('scrollend', () => resolver(), { once: true }));
            }
        });
        await estado.press('ArrowDown');
        await expect(estado).toHaveAttribute('aria-expanded', 'true');
        await page.getByRole('option', { name: 'CV enviado', exact: true }).click();
        await expect(ficha).toBeHidden();
        await expect(disparador).toHaveCount(0);
        const destino = sinVecino ? buscador : page.getByRole('button', { name: 'Ver detalle de Otro fallo reciente', exact: true });
        await expect(destino).toBeFocused();
        await page.getByRole('button', { name: /^Mis postulaciones \d+$/ }).click();
        await expect(disparador).toBeVisible();
        await expect(page.locator('.vista-mobile').getByRole('combobox', { name: 'Estado de postulación para Angular · 25', exact: true })).toContainText('CV enviado');
    });
}

test('mesa: distingue carga, vacío y error sin datos', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?mesa=1&estado=cargando');
    await expect(page.getByRole('status').filter({ hasText: /Sincronizando ofertas:/ })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Seleccionar ofertas de esta página' })).toBeDisabled();
    await page.goto('/?mesa=1&estado=vacio');
    const lista = page.getByRole('region', { name: 'Lista de ofertas de empleo' });
    await expect(lista.getByText('No hay ofertas guardadas', { exact: true })).toBeVisible();
    await page.goto('/?mesa=1&estado=error');
    await expect(lista.getByText('No se pudieron cargar las ofertas', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: /Estado de sincronización: fallida/ })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'REINTENTAR', exact: true })).toBeEnabled();
});
