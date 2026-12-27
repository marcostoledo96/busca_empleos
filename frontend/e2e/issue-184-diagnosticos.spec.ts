import { expect, test } from '@playwright/test';
import { abrirLateralMesa } from './mesa-interacciones';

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
});
