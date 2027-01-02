import { expect, test } from '@playwright/test';
import { abrirLateralMesa, abrirPanelMesa } from './mesa-interacciones';

test.beforeEach(async ({ context }) => {
    await context.route('**/*', ruta => {
        const url = new URL(ruta.request().url());
        return url.origin === 'http://127.0.0.1:4350' && !url.pathname.startsWith('/api/')
            ? ruta.continue() : ruta.abort();
    });
});

for (const width of [1440, 320]) {
    test(`el 403 persistido se consulta manualmente sin invadir la lista (${width}px)`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto('/?mesa=1&issue58=bumeran-403');
        const modal = page.getByRole('dialog', { name: 'Diagnósticos', exact: true });
        const errorDetallado = page.getByText(/No recibí un run ID/).first();
        for (const recarga of [false, true]) {
            if (recarga) await page.reload();
            await expect(page.getByRole('textbox', { name: /buscar ofertas/i })).toBeVisible();
            await expect(modal).toBeHidden();
            await expect(errorDetallado).toBeHidden();
            const aviso = { hasText: 'Una búsqueda requiere atención' };
            await expect(page.getByRole('main').getByRole('alert').filter(aviso)).toHaveCount(0);
            const lateral = await abrirLateralMesa(page);
            const pie = lateral.locator('.sidebar-pie');
            await expect(pie.getByRole('alert').filter(aviso)).toBeVisible();
            const boton = pie.getByRole('button', { name: /Diagnósticos.*requiere atención/i });
            await expect(boton).toBeVisible();
            await boton.focus();
            await page.keyboard.press('Enter');
            await expect(modal).toBeVisible();
            await expect(modal.getByRole('button', { name: 'Revisar fallos', exact: true })).toBeVisible();
            await expect(modal.getByLabel('Estado operativo de búsquedas')).toContainText('http 403');
            const historial = modal.getByLabel('Resultados e historial');
            await historial.locator('summary').first().click();
            await expect(historial.getByText(/ciclo_manual ·/)).toBeVisible();
            expect(await modal.evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            await page.keyboard.press('Escape');
            await expect(modal).toBeHidden();
            await expect(width === 320 ? page.getByRole('button', { name: 'Abrir menú de navegación' }) : boton).toBeFocused();
        }
        const lateral = await abrirLateralMesa(page);
        await lateral.getByRole('button', { name: /Diagnósticos.*requiere atención/i }).click();
        await modal.getByRole('button', { name: 'Revisar fallos', exact: true }).click();
        await expect(modal).toBeHidden();
        await expect(page.locator('.mesa-velo')).toHaveCount(0);
        const seleccion = page.getByRole('region', { name: 'Selección para reevaluación', exact: true });
        await expect(seleccion.getByRole('heading', { name: 'Seleccionar ofertas para reevaluar', exact: true })).toBeFocused();
    });
}

test('el ciclo parcial por un fallo exclusivo de IA deja un aviso sin abrir el detalle', async ({ page }) => {
    await page.goto('/?mesa=1&issue58=parcial-ia');
    const lateral = await abrirLateralMesa(page);
    const diagnosticos = lateral.getByRole('button', { name: /Diagnósticos Con avisos/i });
    await expect(diagnosticos).toBeVisible();
    const modal = page.getByRole('dialog', { name: 'Diagnósticos', exact: true });
    await expect(modal).toBeHidden();
    await diagnosticos.click();
    await expect(modal.getByLabel('Estado operativo de búsquedas'))
        .toContainText('Último ciclo: Parcial · Scraping: Completada · Evaluación: Error');
});

test('quitar el aviso conserva el historial y no silencia una búsqueda nueva', async ({ page }) => {
    await page.goto('/?mesa=1&issue58=bumeran-403');
    const lateral = await abrirLateralMesa(page);
    const pie = lateral.locator('.sidebar-pie');
    const quitar = pie.getByRole('button', { name: 'Quitar aviso', exact: true });
    const diagnosticos = pie.getByRole('button', { name: 'Diagnósticos', exact: true });
    const aviso = pie.getByRole('alert').filter({ hasText: 'Una búsqueda requiere atención' });
    await expect(quitar).toBeVisible();
    await expect(aviso).toBeVisible();
    await quitar.focus();
    await page.keyboard.press('Enter');
    await expect(aviso).toBeHidden();
    await expect(quitar).toBeHidden();
    await expect(diagnosticos).toBeFocused();
    await page.reload();
    await abrirLateralMesa(page);
    await expect(diagnosticos).toBeVisible();
    await expect(aviso).toBeHidden();
    await diagnosticos.click();
    const modal = page.getByRole('dialog', { name: 'Diagnósticos', exact: true });
    await expect(modal.getByLabel('Estado operativo de búsquedas')).toContainText('http 403');
    const historial = modal.getByLabel('Resultados e historial');
    await historial.locator('summary').first().click();
    await expect(historial.getByText(/ciclo_manual ·/)).toBeVisible();
    await page.goto('/?mesa=1&issue58=bumeran-403-otra-busqueda');
    await abrirLateralMesa(page);
    await expect(diagnosticos).toBeVisible();
    await expect(aviso).toBeHidden();
    await page.goto('/?mesa=1&issue58=bumeran-403-nuevo');
    await abrirLateralMesa(page);
    await expect(aviso).toBeVisible();
    await page.evaluate(() => localStorage.setItem('busca-empleos.diagnosticos.aviso-quitado',
        JSON.stringify(['Una búsqueda requiere atención.', 59, null])));
    await page.reload();
    await abrirLateralMesa(page);
    await expect(aviso).toBeHidden();
});

test('quitar un aviso deja visible el otro fallo activo sin perder el diagnóstico', async ({ page }) => {
    await page.goto('/?mesa=1&issue58=fallos-concurrentes');
    const lateral = await abrirLateralMesa(page);
    const aviso = lateral.locator('.sidebar-pie').getByRole('alert');
    const diagnosticos = lateral.getByRole('button', { name: /^Diagnósticos/ });
    const quitar = lateral.getByRole('button', { name: 'Quitar aviso', exact: true });
    await expect(aviso).toHaveText('No pude confirmar el historial de búsquedas.');

    await quitar.press('Enter');
    await expect(aviso).toHaveText('No pude confirmar la configuración de búsquedas.');
    await expect(diagnosticos).toHaveAccessibleName(/Requiere atención/);
    await expect(diagnosticos).toBeFocused();
    await diagnosticos.press('Enter');

    const modal = page.getByRole('dialog', { name: 'Diagnósticos', exact: true });
    const estado = modal.getByLabel('Estado operativo de búsquedas');
    await expect(estado.getByRole('alert').filter({ hasText: 'No pude actualizar el historial' })).toBeVisible();
    await expect(estado.getByRole('alert').filter({ hasText: 'No pude consultar la configuración' })).toBeVisible();
    const historial = modal.getByLabel('Resultados e historial');
    await historial.locator(':scope > summary').click();
    await expect(historial).toHaveAttribute('open', '');

    await page.reload();
    await abrirLateralMesa(page);
    await expect(modal).toBeHidden();
    await expect(aviso).toHaveText('No pude confirmar el historial de búsquedas.');
    await quitar.press('Enter');
    await expect(aviso).toHaveText('No pude confirmar la configuración de búsquedas.');
    await quitar.press('Enter');
    await expect(aviso).toBeHidden();
    await expect(diagnosticos).toBeFocused();

    await diagnosticos.press('Enter');
    const configuracion = modal.getByLabel('Configuración efectiva de búsquedas');
    await configuracion.locator(':scope > summary').click();
    await configuracion.getByRole('button', { name: 'Actualizar configuración guardada' }).click();
    await historial.locator(':scope > summary').click();
    const reintentarHistorial = historial.getByRole('button', { name: 'Actualizar historial', exact: true });
    await reintentarHistorial.click();
    await expect(estado.getByRole('alert')).toHaveCount(0);
    await reintentarHistorial.click();
    await expect(estado.getByRole('alert').filter({ hasText: 'No pude actualizar el historial' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(aviso).toHaveText('No pude confirmar el historial de búsquedas.');
});

test('un ciclo y una búsqueda individual fallidos se descartan por separado', async ({ page }) => {
    await page.goto('/?mesa=1&issue58=ciclo-e-individual-fallidos');
    const lateral = await abrirLateralMesa(page);
    const aviso = lateral.locator('.sidebar-pie').getByRole('alert');
    const quitar = lateral.getByRole('button', { name: 'Quitar aviso', exact: true });
    const diagnosticos = lateral.getByRole('button', { name: /^Diagnósticos/ });
    const modal = page.getByRole('dialog', { name: 'Diagnósticos', exact: true });
    const estado = modal.getByLabel('Estado operativo de búsquedas');
    const extraerLinkedin = async () => {
        const extraccion = await abrirPanelMesa(page, 'Extraer ofertas');
        await extraccion.locator('input[value="linkedin"]').check();
        await extraccion.getByRole('button', { name: 'Confirmar extracción', exact: true }).click();
        await expect(page.getByText('Fallo individual sintético', { exact: true }).last()).toBeVisible();
        if (await extraccion.isVisible()) await page.keyboard.press('Escape');
        await expect(extraccion).toBeHidden();
    };

    await expect(aviso).toHaveText('Último ciclo: Error.');
    await extraerLinkedin();
    await quitar.press('Enter');
    await expect(aviso).toHaveText('Una búsqueda individual requiere atención.');
    await expect(diagnosticos).toBeFocused();
    await diagnosticos.press('Enter');
    await expect(estado.getByText(/Ciclo.*Cuota sintética agotada/)).toBeVisible();
    await expect(estado.getByText(/Búsqueda individual.*502.*Fallo individual sintético/)).toBeVisible();
    const historial = modal.getByLabel('Resultados e historial');
    await historial.locator(':scope > summary').click();
    await expect(historial.getByText(/^ciclo_manual ·.*Error/)).toBeVisible();
    await expect(historial.getByText(/^individual ·.*Error/)).toBeVisible();
    await page.keyboard.press('Escape');

    await quitar.press('Enter');
    await expect(aviso).toBeHidden();
    await expect(diagnosticos).toBeFocused();
    await extraerLinkedin();
    await expect(aviso).toHaveText('Una búsqueda individual requiere atención.');
    await page.reload();
    await abrirLateralMesa(page);
    await expect(aviso).toBeHidden();
});
