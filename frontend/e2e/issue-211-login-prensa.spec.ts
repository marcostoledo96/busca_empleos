import { expect, test } from '@playwright/test';

const baseLogin = '/login?mesa=1&rutas=1';
const anchos = [
    { width: 320, height: 740, minimoAccion: 47 },
    { width: 390, height: 844, minimoAccion: 47 },
    { width: 768, height: 960, minimoAccion: 52 },
    { width: 1024, height: 860, minimoAccion: 52 },
    { width: 1440, height: 900, minimoAccion: 52 },
] as const;

function parsearRgb(valor: string): [number, number, number] {
    const coincidencia = valor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!coincidencia) throw new Error(`Color RGB no reconocido: ${valor}`);
    return [Number(coincidencia[1]), Number(coincidencia[2]), Number(coincidencia[3])];
}

function luminancia([r, g, b]: [number, number, number]): number {
    const canal = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * canal(r) + 0.7152 * canal(g) + 0.0722 * canal(b);
}

function contraste(a: string, b: string): number {
    const la = luminancia(parsearRgb(a));
    const lb = luminancia(parsearRgb(b));
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test.beforeEach(async ({ context }) => {
    await context.route('**/*', ruta => {
        const url = new URL(ruta.request().url());
        return url.origin === 'http://127.0.0.1:4350' && ruta.request().method() === 'GET' && !url.pathname.startsWith('/api')
            ? ruta.continue() : ruta.abort();
    });
});

for (const tema of ['claro', 'oscuro'] as const) {
    test(`Prensa mantiene layout, objetivos táctiles, sin overflow y contraste AA en ${tema}`, async ({ page }) => {
        for (const vista of anchos) {
            await page.setViewportSize({ width: vista.width, height: vista.height });
            await page.goto(`${baseLogin}&tema=${tema}&authLogin=espera`);
            await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();

            const metricas = await page.evaluate(() => {
                const doc = document.documentElement;
                const temaBtn = document.querySelector<HTMLElement>('.login-tema')!.getBoundingClientRect();
                const googleBtn = document.querySelector<HTMLElement>('.login-btn-google')!.getBoundingClientRect();
                const demoBtn = document.querySelector<HTMLElement>('.login-btn-invitado')!.getBoundingClientRect();
                const cubierta = document.querySelector<HTMLElement>('.login-cubierta')!.getBoundingClientRect();
                const acceso = document.querySelector<HTMLElement>('.login-acceso')!.getBoundingClientRect();
                const footer = document.querySelector<HTMLElement>('.login-footer')!.getBoundingClientRect();
                const titulo = document.querySelector<HTMLElement>('#login-titulo')!;
                const desc = document.querySelector<HTMLElement>('#login-nota-privada')!;
                const googleEl = document.querySelector<HTMLElement>('.login-btn-google')!;
                const demoEl = document.querySelector<HTMLElement>('.login-btn-invitado')!;
                const notaDemo = document.querySelector<HTMLElement>('#login-nota-demo')!;
                const superficieAcceso = getComputedStyle(document.querySelector<HTMLElement>('.login-pliego')!).backgroundColor;
                const superficieCubierta = getComputedStyle(document.querySelector<HTMLElement>('.login-cubierta')!).backgroundColor;
                return {
                    scrollWidth: doc.scrollWidth,
                    innerWidth: window.innerWidth,
                    scrollHeight: doc.scrollHeight,
                    innerHeight: window.innerHeight,
                    tema: { w: temaBtn.width, h: temaBtn.height },
                    google: { w: googleBtn.width, h: googleBtn.height, top: googleBtn.top, bottom: googleBtn.bottom },
                    demo: { w: demoBtn.width, h: demoBtn.height, top: demoBtn.top, bottom: demoBtn.bottom },
                    cubierta: { bottom: cubierta.bottom, right: cubierta.right },
                    acceso: { top: acceso.top, left: acceso.left },
                    footer: { bottom: footer.bottom },
                    papeles: document.querySelectorAll('.login-ilustracion .login-papel').length,
                    colores: {
                        titulo: getComputedStyle(titulo).color,
                        cubierta: superficieCubierta,
                        desc: getComputedStyle(desc).color,
                        superficieAcceso,
                        googleTexto: getComputedStyle(googleEl).color,
                        googleFondo: getComputedStyle(googleEl).backgroundColor,
                        demoTexto: getComputedStyle(demoEl).color,
                        demoFondo: getComputedStyle(demoEl).backgroundColor,
                        notaDemo: getComputedStyle(notaDemo).color,
                    },
                };
            });

            expect(metricas.papeles).toBe(3);
            expect(metricas.scrollWidth).toBeLessThanOrEqual(metricas.innerWidth);
            expect(metricas.tema.w).toBeGreaterThanOrEqual(44);
            expect(metricas.tema.h).toBeGreaterThanOrEqual(44);
            expect(metricas.google.h).toBeGreaterThanOrEqual(vista.minimoAccion);
            expect(metricas.demo.h).toBeGreaterThanOrEqual(vista.minimoAccion);
            expect(metricas.demo.top).toBeGreaterThanOrEqual(metricas.google.bottom);

            if (vista.width <= 680) {
                expect(metricas.acceso.top).toBeGreaterThanOrEqual(metricas.cubierta.bottom - 1);
            } else {
                expect(metricas.acceso.left).toBeGreaterThanOrEqual(metricas.cubierta.right - 1);
            }

            expect(contraste(metricas.colores.titulo, metricas.colores.cubierta)).toBeGreaterThanOrEqual(4.5);
            expect(contraste(metricas.colores.desc, metricas.colores.superficieAcceso)).toBeGreaterThanOrEqual(4.5);
            expect(contraste(metricas.colores.googleTexto, metricas.colores.googleFondo)).toBeGreaterThanOrEqual(4.5);
            expect(contraste(metricas.colores.demoTexto, metricas.colores.demoFondo)).toBeGreaterThanOrEqual(4.5);
            expect(contraste(metricas.colores.notaDemo, metricas.colores.superficieAcceso)).toBeGreaterThanOrEqual(4.5);
        }
    });
}

test('Prensa conserva carga, error, cancelación, sesión expirada, demo, teclado y movimiento reducido', async ({ page }) => {
    // Carga y movimiento reducido
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${baseLogin}&tema=claro&authLogin=espera`);
    const google = page.getByRole('button', { name: 'Continuar con Google', exact: true });
    const demo = page.getByRole('button', { name: 'Ver demostración', exact: true });
    const alturaAntes = (await google.boundingBox())!.height;

    await google.click();
    await expect(page.locator('.login-btn-google')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('.login-btn-google')).toBeDisabled();
    await expect(demo).toBeDisabled();
    await expect(page.locator('.login-estado-sr')).toHaveText('Iniciando sesión…');
    expect((await page.locator('.login-btn-google').boundingBox())!.height).toBeCloseTo(alturaAntes, 0.5);
    const animacionSpinner = await page.locator('.login-spinner').evaluate(el => getComputedStyle(el).animationName);
    expect(animacionSpinner).toBe('none');

    // Error real del popup
    await page.goto(`${baseLogin}&tema=claro&authLogin=error`);
    await page.getByRole('button', { name: 'Continuar con Google', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('No pude iniciar sesión con Google. Volvé a intentarlo.');
    await expect(page.getByRole('button', { name: 'Continuar con Google', exact: true })).toBeEnabled();

    // Cierre de popup sin error
    await page.goto(`${baseLogin}&tema=claro&authLogin=cancelado`);
    await page.getByRole('button', { name: 'Continuar con Google', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Continuar con Google', exact: true })).toBeEnabled();

    // Teclado y foco visible
    await page.goto(`${baseLogin}&tema=claro&authLogin=espera`);
    await page.keyboard.press('Tab');
    await expect(page.locator('.login-tema')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('.login-btn-google')).toBeFocused();
    const outline = await page.locator('.login-btn-google').evaluate(el => {
        const estilo = getComputedStyle(el);
        return { width: parseFloat(estilo.outlineWidth), style: estilo.outlineStyle, color: estilo.outlineColor };
    });
    expect(outline.style).toBe('solid');
    expect(outline.width).toBeGreaterThanOrEqual(2);
    await page.keyboard.press('Tab');
    await expect(page.locator('.login-btn-invitado')).toBeFocused();

    // Alternar tema y entrar a demostración
    await page.locator('.login-tema').click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.locator('.login-btn-invitado').click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('status').filter({ hasText: 'MODO_DEMO' })).toBeVisible();
});

test('Prensa restaura el foco visible en Google tras error y cancelación, evita doble popup y permite entrar', async ({ page }) => {
    // Error con espera real: Tab -> Enter -> espera -> alerta -> foco visible en Google -> Enter reintenta hasta dashboard privado.
    await page.goto(`${baseLogin}&tema=claro&authLogin=error&demoraAuth=180`);
    await page.keyboard.press('Tab');
    await expect(page.locator('.login-tema')).toBeFocused();
    await page.keyboard.press('Tab');
    const google = page.locator('.login-btn-google');
    await expect(google).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(google).toBeDisabled();
    // Un segundo disparo por código o tecla durante la espera no abre un segundo popup.
    await page.evaluate(() => {
        const btn = document.querySelector<HTMLButtonElement>('.login-btn-google');
        btn?.click();
    });
    await page.keyboard.press('Enter');

    await expect(page.getByRole('alert')).toHaveText('No pude iniciar sesión con Google. Volvé a intentarlo.');
    await expect(google).toBeEnabled();
    await expect(google).toBeFocused();
    await expect(google).toHaveCSS('outline-style', 'solid');
    await expect(google).toHaveCSS('outline-width', '2px');
    expect(await page.evaluate(() => (window as unknown as { __popupsPrensa?: number }).__popupsPrensa)).toBe(1);

    // Ahora permito que el reintento por Enter tenga éxito y alcance el dashboard privado (sin MODO_DEMO).
    await page.evaluate(() => sessionStorage.setItem('prensa-auth-resultado', 'ok'));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'Mesa de revisión', exact: true })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'MODO_DEMO' })).toHaveCount(0);

    // Cancelación de popup con espera real: sin alerta y foco visible de vuelta en Google.
    await page.evaluate(() => sessionStorage.removeItem('prensa-auth-resultado'));
    await page.goto(`${baseLogin}&tema=oscuro&authLogin=cancelado&demoraAuth=180`);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(google).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(google).toBeDisabled();
    await expect(google).toBeEnabled();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(google).toBeFocused();
    await expect(google).toHaveCSS('outline-style', 'solid');
    await expect(google).toHaveCSS('outline-width', '2px');
    expect(await page.evaluate(() => (window as unknown as { __popupsPrensa?: number }).__popupsPrensa)).toBe(1);

    // Si durante la espera el usuario enfoca otro control, no se le roba el foco.
    await page.goto(`${baseLogin}&tema=claro&authLogin=error&demoraAuth=220`);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(google).toBeDisabled();
    await page.locator('.login-tema').focus();
    await expect(page.locator('.login-tema')).toBeFocused();
    await expect(page.getByRole('alert')).toHaveText('No pude iniciar sesión con Google. Volvé a intentarlo.');
    await expect(page.locator('.login-tema')).toBeFocused();
});
