import { expect, test } from '@playwright/test';
import { abrirLateralMesa, cerrarLateralMesa } from './mesa-interacciones';

const tablero = '/?mesa=1&tabla=1&issue180=1&rutas=1';
const opciones = ['DASHBOARD', 'PREFERENCIAS', 'MI CV'];

test.beforeEach(async ({ context }) => {
    await context.route('**/*', ruta => {
        const url = new URL(ruta.request().url());
        return url.origin === 'http://127.0.0.1:4350' && !url.pathname.startsWith('/api')
            ? ruta.continue() : ruta.abort();
    });
});

for (const [width, height] of [[1440, 900], [1220, 900], [768, 900], [390, 844], [320, 844], [720, 450]]) {
    test(`#184: la navegación y su geometría se conservan a ${width}×${height}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.goto(tablero);
        const main = page.getByRole('main');
        const tema = page.getByRole('button', { name: 'Cambiar tema visual', exact: true });
        const abrir = page.getByRole('button', { name: 'Abrir menú de navegación', exact: true });
        const compacto = width <= 1220;
        const obtenerGeometria = async (activo: string, oscuro = false) => {
            if (compacto) {
                await expect(abrir).toBeVisible();
                const marcaCabecera = page.getByRole('banner').locator('.sidebar-titulo');
                await expect(marcaCabecera).toHaveText(/^\|\s*BUSCO_TRABAJO$/);
                await expect(marcaCabecera.locator('img')).toBeVisible();
            } else await expect(abrir).toBeHidden();
            const cajas = [await tema.boundingBox(), ...(compacto ? [await abrir.boundingBox()] : [])];
            const lateral = await abrirLateralMesa(page);
            const enlaces = lateral.getByRole('link');
            await expect(enlaces).toHaveText(opciones);
            const seleccionado = lateral.getByRole('link', { name: activo, exact: true });
            await expect(seleccionado).toHaveAttribute('aria-current', 'page');
            const [x, ancho] = await seleccionado.evaluate(enlace => {
                const marco = enlace.closest('.sidebar')!;
                return [enlace.getBoundingClientRect().left - marco.getBoundingClientRect().left,
                    enlace.getBoundingClientRect().width - marco.clientWidth];
            });
            expect(x).toBe(0);
            expect(Math.abs(ancho)).toBeLessThan(1); // clientWidth se redondea a un píxel entero.
            const enTablero = activo === 'DASHBOARD';
            await expect(seleccionado).toHaveCSS('background-color', oscuro ? (enTablero ? 'rgb(39, 47, 56)' : 'rgb(255, 255, 255)') : 'rgb(0, 0, 0)');
            const marca = lateral.locator('.sidebar-titulo');
            const logo = marca.locator('img');
            await expect(marca).toHaveText(/^\|\s*BUSCO_TRABAJO$/);
            await expect(logo).toBeVisible();
            await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(32);
            const logoCaja = (await logo.boundingBox())!;
            expect(logoCaja.width).toBe(logoCaja.height);
            const separador = (await marca.getByText('|', { exact: true }).boundingBox())!;
            const nombre = (await marca.getByText('BUSCO_TRABAJO', { exact: true }).boundingBox())!;
            expect(separador.x + separador.width).toBeLessThan(nombre.x);
            expect(nombre.x + nombre.width).toBeLessThanOrEqual(logoCaja.x + 1);
            const sesion = lateral.getByRole('button', { name: 'Salir del modo demo', exact: true });
            for (const opcion of [...await enlaces.all(), sesion, logo]) cajas.push(await opcion.boundingBox());
            await expect(lateral.getByText('Sincronizado', { exact: true })).toHaveCount(0);
            await expect(lateral.getByRole('button', { name: 'Más operaciones', exact: true })).toHaveCount(0);
            await expect(lateral.getByText('Filtros', { exact: true })).toHaveCount(0);
            return { lateral, cajas };
        };
        const sinDesborde = async () => {
            const { ancho, contenido } = await page.evaluate(() => ({
                ancho: document.documentElement.clientWidth, contenido: document.documentElement.scrollWidth,
            }));
            expect(contenido).toBeLessThanOrEqual(ancho);
        };

        await expect(main.getByRole('button', { name: 'Más operaciones', exact: true })).toBeVisible();
        await expect(main.getByText('Filtros', { exact: true })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Jobs by Adzuna' })).toHaveCount(0);
        await sinDesborde();
        const claro = await obtenerGeometria('DASHBOARD', false);
        await cerrarLateralMesa(page);
        await tema.click();
        await expect(page.locator('html')).toHaveClass(/\bdark\b/);
        const oscuro = await obtenerGeometria('DASHBOARD', true);
        expect(oscuro.cajas).toEqual(claro.cajas);
        await oscuro.lateral.getByRole('link', { name: 'PREFERENCIAS', exact: true }).click();
        await expect(page).toHaveURL(/\/preferencias$/, { timeout: 5000 });
        await expect(main.getByRole('heading', { name: 'Preferencias de búsqueda' })).toBeVisible();
        await expect(main.getByRole('button', { name: 'Más operaciones', exact: true })).toHaveCount(0);
        await expect(main.getByText('Filtros', { exact: true })).toHaveCount(0);
        await sinDesborde();
        const preferencias = await obtenerGeometria('PREFERENCIAS', true);
        expect(preferencias.cajas).toEqual(oscuro.cajas);
        await preferencias.lateral.getByRole('link', { name: 'DASHBOARD', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Mesa de revisión' })).toBeVisible();
        await page.goto(tablero);
        await expect(page.locator('html')).toHaveClass(/\bdark\b/);
        expect((await obtenerGeometria('DASHBOARD', true)).cajas).toEqual(oscuro.cajas);
    });
}
