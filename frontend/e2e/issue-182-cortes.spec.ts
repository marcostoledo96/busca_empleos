import { expect, test } from '@playwright/test';

test.beforeEach(async ({ context }) => {
    await context.route('**/*', ruta => {
        const { origin, pathname } = new URL(ruta.request().url());
        return origin === 'http://127.0.0.1:4350' && !pathname.startsWith('/api') && ruta.request().method() === 'GET'
            ? ruta.continue() : ruta.abort();
    });
});

for (const oscuro of [false, true]) {
    test(`cruza 1220 y 990 en ambos sentidos con teclado, selección y ficha (${oscuro ? 'oscuro' : 'claro'})`, async ({ page }) => {
        await page.setViewportSize({ width: 1221, height: 900 });
        await page.goto('/?mesa=1&tabla=1&issue180=1');
        if (oscuro) await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
        const lateral = page.getByRole('navigation', { name: 'Navegación principal' });
        const menu = page.getByRole('button', { name: 'Abrir menú de navegación' });
        const dialogoMenu = page.getByRole('dialog', { name: 'Menú de navegación' });
        const buscar = page.getByRole('textbox', { name: /buscar ofertas/i });
        const detalle = page.getByRole('button', { name: 'Ver detalle de Angular · 25', exact: true });
        const ficha = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Angular · 25', exact: true }) });
        const medir = async (ancho: number) => {
            await page.setViewportSize({ width: ancho, height: 900 });
            await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(ancho);
        };
        await lateral.getByRole('link', { name: /^Dashboard$/i }).focus();
        await medir(1220);
        await expect(menu).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(dialogoMenu).toBeVisible();
        await medir(1219);
        await expect(dialogoMenu).toBeVisible();
        await medir(1221);
        await expect(lateral.getByRole('link', { name: /^Dashboard$/i })).toBeFocused();
        await expect(menu).toBeHidden();

        await buscar.fill('Angular');
        const marcada = page.getByRole('checkbox', { name: /Seleccionar (en tarjeta )?Angular · 25/ });
        await marcada.check();
        await medir(991);
        await detalle.click();
        await expect(ficha).toBeVisible();
        await medir(990);
        await medir(989);
        await expect(ficha).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(ficha).toBeHidden();
        await expect(buscar).toBeFocused();
        await expect(buscar).toHaveValue('Angular');
        // El cambio de superficie conserva la consulta, pero la selección se vuelve a hacer sobre la nueva página.
        await expect(marcada).not.toBeChecked();
        await expect(page.getByRole('region', { name: 'Lista de ofertas de empleo' })).toBeVisible();
        await medir(990);
        await marcada.check();
        await detalle.click();
        await expect(ficha).toBeVisible();
        await medir(991);
        await expect(ficha).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(ficha).toBeHidden();
        await expect(page.getByRole('region', { name: 'Tabla de ofertas de empleo' })).toBeVisible();
        await expect(buscar).toHaveCount(1);
        await expect(buscar).toBeFocused();
        await expect(marcada).not.toBeChecked();
    });
}

for (const width of [320, 760]) {
    test(`ampliar solo el texto al 200 % no desborda a ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/?mesa=1&tabla=1&issue180=1');
        await page.addStyleTag({ content: 'html { font-size: 200%; }' });
        await expect(page.getByRole('checkbox', { name: 'Incluir descripción' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Evaluar ofertas pendientes con IA' })).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });
}
