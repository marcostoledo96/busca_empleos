import { expect, test } from '@playwright/test';

const dirCapturas = process.env['CAPTURAS_207_DIR'];

test.beforeEach(async ({ context, page }) => {
    await context.route('**/*', ruta => {
        const url = new URL(ruta.request().url());
        return url.origin === 'http://127.0.0.1:4350' && !url.pathname.startsWith('/api')
            ? ruta.continue() : ruta.abort();
    });
    await page.clock.setFixedTime(new Date('2026-10-19T12:00:00.000Z'));
});

for (const [nombre, width, height, tema] of [
    ['desktop-claro', 1440, 900, 'claro'],
    ['desktop-oscuro', 1440, 900, 'oscuro'],
    ['mobile-claro', 390, 844, 'claro'],
    ['mobile-oscuro', 390, 844, 'oscuro'],
] as const) {
    test(`#207: selección multipágina, global filtrada e historial completo en ${nombre}`, async ({ page }, info) => {
        const rutaCaptura = (archivo: string) => dirCapturas ? `${dirCapturas}/${archivo}` : info.outputPath(archivo);
        await page.setViewportSize({ width, height });
        await page.goto(`/?mesa=1&escenario207=1&total207=245&tema=${tema}`);
        const esMobile = width <= 990;
        const revision = page.getByRole('region', { name: 'Selección para reevaluación', exact: true });
        await page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' }).click();
        await expect(revision).toBeVisible();
        await expect(revision).toContainText('245');

        const selPagina = esMobile
            ? revision.locator('.vista-mobile input[aria-label="Seleccionar ofertas de esta página"]')
            : revision.locator('.vista-desktop thead input[aria-label="Seleccionar ofertas de esta página"]');
        await selPagina.check();
        await expect(revision.locator('.reevaluacion-seleccion')).toContainText('20 ofertas seleccionadas');

        // Página 2 conserva los 20 anteriores.
        const btnSiguiente = esMobile
            ? revision.locator('.cards-paginador__btn[aria-label="Página siguiente"]')
            : revision.locator('.p-paginator-next');
        await btnSiguiente.click();
        await expect(revision.locator('.reevaluacion-seleccion')).toContainText('20 ofertas seleccionadas');
        await expect(selPagina).not.toBeChecked();
        await selPagina.check();
        await expect(revision.locator('.reevaluacion-seleccion')).toContainText('40 ofertas seleccionadas');

        // Acción masiva de postulación sólo afecta la página visible (20 de 40).
        const toolbarBulk = revision.getByRole('toolbar', { name: 'Acciones masivas sobre ofertas seleccionadas' });
        await expect(toolbarBulk).toBeVisible();

        // Volver a página 1 y desmarcar individualmente.
        const btnAnterior = esMobile
            ? revision.locator('.cards-paginador__btn[aria-label="Página anterior"]')
            : revision.locator('.p-paginator-prev');
        await btnAnterior.click();
        const primeraCasilla = esMobile
            ? revision.locator('.vista-mobile article input[type="checkbox"]').first()
            : revision.locator('.vista-desktop tbody input[type="checkbox"]').first();
        await primeraCasilla.uncheck();
        await expect(revision.locator('.reevaluacion-seleccion')).toContainText('39 ofertas seleccionadas');
        await expect(selPagina).toHaveJSProperty('indeterminate', true);

        // Seleccionar todas las ofertas filtradas (245 > 200) y comprobar control único de limpieza global.
        await revision.locator('[data-accion="seleccionar-todas-filtradas"]').click();
        await expect(revision.locator('.reevaluacion-seleccion')).toContainText('245 ofertas seleccionadas');
        await expect(revision.getByRole('button', { name: /^(Limpiar selección|Deseleccionar todas)$/ })).toHaveCount(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        const archivoSeleccion = `despues-${nombre}.png`;
        await page.screenshot({ path: info.outputPath(archivoSeleccion), fullPage: true });
        if (dirCapturas) await page.screenshot({ path: `${dirCapturas}/${archivoSeleccion}`, fullPage: true });

        // La X de la barra de postulación sólo quita la página visible, conservando las otras 225.
        await toolbarBulk.getByRole('button', { name: 'Quitar selección de esta página' }).click();
        await expect(revision.locator('.reevaluacion-seleccion')).toContainText('225 ofertas seleccionadas');
        await revision.locator('[data-accion="seleccionar-todas-filtradas"]').click();
        await expect(revision.locator('.reevaluacion-seleccion')).toContainText('245 ofertas seleccionadas');

        // Confirmación única muestra grupos secuenciales de hasta 200 y seguimiento incluido en claro y oscuro.
        await revision.locator('[data-accion="reevaluar"]').click();
        const confirmacion = page.getByRole('dialog', { name: 'Confirmar reevaluación' });
        await expect(confirmacion).toContainText('245 ofertas');
        await expect(confirmacion).toContainText('2 grupos secuenciales de hasta 200');
        await expect(confirmacion).toContainText('llamadas pagas');
        await expect(confirmacion).toContainText('1 postulada');
        await expect(confirmacion).toContainText('1 descartada');
        const archivoConfirmacion = `despues-confirmacion-${nombre}.png`;
        await page.screenshot({ path: info.outputPath(archivoConfirmacion) });
        if (dirCapturas) await page.screenshot({ path: `${dirCapturas}/${archivoConfirmacion}` });
        await confirmacion.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(confirmacion).toBeHidden();
        await expect(revision.locator('.reevaluacion-seleccion')).toContainText('245 ofertas seleccionadas');

        // Activar historial completo incluye las 5 ofertas antiguas (>30 días).
        await page.locator('#filtro-historial-completo').check();
        await expect(revision.locator('[data-accion="seleccionar-todas-filtradas"]')).toContainText('250');
        await expect(revision.locator('.reevaluacion-seleccion')).toContainText('245 ofertas seleccionadas');

        // Volver a reciente mantiene las 245 recientes (sin excluir ninguna de las 245).
        await page.locator('#filtro-historial-completo').uncheck();
        await expect(revision.locator('.reevaluacion-seleccion')).toContainText('245 ofertas seleccionadas');
    });

    test(`#207: progreso multigrupo y cancelación en ${nombre}`, async ({ page }, info) => {
        await page.setViewportSize({ width, height });
        await page.clock.install({ time: new Date('2026-10-19T12:00:00.000Z') });
        await page.goto(`/?mesa=1&escenario207=1&total207=245&modo207=progreso&tema=${tema}`);
        const revision = page.getByRole('region', { name: 'Selección para reevaluación', exact: true });
        await page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' }).click();
        await revision.locator('[data-accion="seleccionar-todas-filtradas"]').click();
        await revision.locator('[data-accion="reevaluar"]').click();
        await page.getByRole('dialog', { name: 'Confirmar reevaluación' })
            .getByRole('button', { name: 'Confirmar reevaluación' }).click();

        await page.clock.fastForward(2000);
        const progreso = page.getByText(/Grupo 1\/2/);
        await expect(progreso).toBeVisible();
        const archivoProgreso = `despues-progreso-${nombre}.png`;
        await page.screenshot({ path: info.outputPath(archivoProgreso) });
        if (dirCapturas) await page.screenshot({ path: `${dirCapturas}/${archivoProgreso}` });

        await page.getByRole('button', { name: /Cancelar/i }).first().click();
        await page.clock.fastForward(2000);
        await expect(page.getByText(/cancelad/i).first()).toBeVisible();
    });
}

test('#207: confirma 245 ofertas y encadena 200 + 45 secuencialmente sin duplicados', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.install({ time: new Date('2026-10-19T12:00:00.000Z') });
    await page.goto('/?mesa=1&escenario207=1&total207=245&modo207=fallo-aislado&tema=claro');
    const revision = page.getByRole('region', { name: 'Selección para reevaluación', exact: true });
    await page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' }).click();
    await revision.locator('[data-accion="seleccionar-todas-filtradas"]').click();
    await revision.locator('[data-accion="reevaluar"]').click();
    await page.getByRole('dialog', { name: 'Confirmar reevaluación' })
        .getByRole('button', { name: 'Confirmar reevaluación' }).click();

    await page.clock.fastForward(2000);
    await page.clock.fastForward(2000);

    await expect(page.locator('.panel-alerta-eval')).toContainText('243 resultado(s) actualizado(s)');
    const cuerpos = await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem('fixture:lotes207') || '[]') as Array<{ metodo: string; ruta: string; cuerpo: { ids: number[] } }>
    );
    const lotes = cuerpos.filter(c => c.metodo === 'POST' && c.ruta === '/evaluacion/ejecutar');
    expect(lotes.length).toBe(2);
    expect(lotes[0].cuerpo.ids.length).toBe(200);
    expect(lotes[1].cuerpo.ids.length).toBe(45);
    const todos = [...lotes[0].cuerpo.ids, ...lotes[1].cuerpo.ids];
    expect(new Set(todos).size).toBe(245);
});

test('#207: corte global detiene el encadenamiento tras el primer grupo', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.install({ time: new Date('2026-10-19T12:00:00.000Z') });
    await page.goto('/?mesa=1&escenario207=1&total207=245&modo207=corte&tema=claro');
    const revision = page.getByRole('region', { name: 'Selección para reevaluación', exact: true });
    await page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' }).click();
    await revision.locator('[data-accion="seleccionar-todas-filtradas"]').click();
    await revision.locator('[data-accion="reevaluar"]').click();
    await page.getByRole('dialog', { name: 'Confirmar reevaluación' })
        .getByRole('button', { name: 'Confirmar reevaluación' }).click();

    await page.clock.fastForward(2000);

    await expect(page.locator('.panel-alerta-eval')).toContainText('226 pendiente(s) del lote');
    const cuerpos = await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem('fixture:lotes207') || '[]') as Array<{ metodo: string; ruta: string; cuerpo: { ids: number[] } }>
    );
    const lotes = cuerpos.filter(c => c.metodo === 'POST' && c.ruta === '/evaluacion/ejecutar');
    expect(lotes.length).toBe(1);
    expect(lotes[0].cuerpo.ids.length).toBe(200);
});
