import { expect, test, type Locator } from '@playwright/test';
import { abrirFiltrosMesa } from './mesa-interacciones';

test.beforeEach(async ({ context }) => {
    await context.route('**/*', ruta => {
        const { origin, pathname } = new URL(ruta.request().url());
        return origin === 'http://127.0.0.1:4350' && !pathname.startsWith('/api') && ruta.request().method() === 'GET'
            ? ruta.continue() : ruta.abort();
    });
});

test('Mesa A muestra el nuevo título visible sin cambiar su nombre accesible', async ({ page }) => {
    await page.goto('/?mesa=1&tabla=1&issue180=1');
    await expect(page.getByRole('heading', { name: 'Mesa de revisión', exact: true })).toHaveText('Ofertas disponibles');
});

test('la atribución y Ver original son enlaces distintos en fila, tarjeta y ficha', async ({ page }) => {
    const titulo = 'Frontend Angular · anuncio sintético de Adzuna';
    const etiquetaOrigen = async (enlace: Locator) => {
        await expect(enlace).toBeVisible();
        await expect(enlace).toHaveAttribute('href', 'https://example.invalid/ofertas/501');
        await expect(enlace).toHaveAttribute('rel', 'noopener noreferrer');
        await expect(enlace).toHaveText(/Ver original/i);
    };
    const atribucion = async (dentro: Locator) => {
        const enlace = dentro.getByRole('link', { name: 'Adzuna', exact: true });
        await expect(enlace).toBeVisible();
        await expect(enlace).toHaveAttribute('href', 'https://www.adzuna.co.uk');
        const caja = (await enlace.boundingBox())!;
        expect(caja.width).toBeGreaterThanOrEqual(116);
        expect(caja.height).toBeGreaterThanOrEqual(23);
        expect(caja.x + caja.width).toBeLessThanOrEqual((await page.viewportSize())!.width);
    };

    await page.clock.setFixedTime(new Date('2026-01-19T15:00:00Z'));
    await page.goto('/?mesa=1&detalle=adzuna');
    const filtros = await abrirFiltrosMesa(page);
    await filtros.getByRole('button', { name: 'Aprobadas 2', exact: true }).click();
    await page.keyboard.press('Escape');
    for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
        const vista = page.getByRole('region', { name: width > 990 ? 'Tabla de ofertas de empleo' : 'Lista de ofertas de empleo', exact: true });
        const registros = vista.locator(width > 990 ? 'tbody > tr' : 'article');
        const registro = registros.filter({ hasText: titulo });
        await expect(registros).toHaveCount(2);
        await expect(registros.filter({ hasText: 'Segunda oferta sintética' }).getByRole('link', { name: 'Adzuna', exact: true })).toHaveCount(0);
        await atribucion(registro);
        const enlace = registro.getByRole('link', { name: `Ver original de ${titulo}`, exact: true });
        await etiquetaOrigen(enlace);
        await expect(enlace.getByText('Ver original', { exact: true })).toBeVisible();
        const abrir = registro.getByRole('button', { name: `Ver detalle de ${titulo}`, exact: true });
        await abrir.click();
        const ficha = page.getByRole('dialog', { name: titulo, exact: true });
        await expect(ficha).toBeVisible();
        await atribucion(ficha);
        await etiquetaOrigen(ficha.getByRole('link', { name: 'Abrir oferta en página original', exact: true }));
        await page.keyboard.press('Escape');
        await expect(abrir).toBeFocused();
    }
});
