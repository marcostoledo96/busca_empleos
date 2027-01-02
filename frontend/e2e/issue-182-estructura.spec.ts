import { expect, test } from '@playwright/test';

const consulta = '?mesa=1&rutas=1&tabla=1&issue180=1';

test.beforeEach(async ({ context }) => {
    await context.route('**/*', ruta => {
        const url = new URL(ruta.request().url());
        return url.origin === 'http://127.0.0.1:4350' && ruta.request().method() === 'GET' && !url.pathname.startsWith('/api')
            ? ruta.continue() : ruta.abort();
    });
});

test('el encabezado identifica Mi CV en carga directa, navegación, atrás y recarga', async ({ page }) => {
    await page.goto('/cv' + consulta);
    const seccion = page.getByRole('banner').locator('.topbar-seccion');
    const lateral = page.getByRole('navigation', { name: 'Navegación principal', exact: true });
    const miCv = lateral.getByRole('link', { name: 'MI CV', exact: true });
    await expect(miCv).toHaveAttribute('aria-current', 'page');
    await expect(seccion).toHaveText('MI CV');
    await page.reload();
    await expect(seccion).toHaveText('MI CV');
    await lateral.getByRole('link', { name: 'PREFERENCIAS', exact: true }).click();
    await expect(seccion).toHaveText('PREFERENCIAS');
    await miCv.click();
    await expect(seccion).toHaveText('MI CV');
    await page.goBack();
    await expect(seccion).toHaveText('PREFERENCIAS');
    await page.goForward();
    await expect(seccion).toHaveText('MI CV');
    await expect(miCv).toHaveAttribute('aria-current', 'page');
});

test('el acceso muestra las acciones en español y conserva el aviso de demostración', async ({ page }) => {
    await page.goto('/login' + consulta + '&motivo=sesion-expirada');
    await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continuar con Google', exact: true })).toHaveText('Continuar con Google');
    await expect(page.getByRole('button', { name: 'Ver demostración', exact: true })).toHaveText('Ver demostración');
    await expect(page.getByText('La demostración usa datos sintéticos y no accede a información privada.', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveText(/Tu sesión expiró/);
    await expect(page.getByRole('navigation', { name: 'Navegación principal' })).toHaveCount(0);
});
