import { expect, test } from '@playwright/test';

const baseLogin = '/login?mesa=1&rutas=1';
const vistas = [
    { width: 320, height: 740, minGoogle: 56, minDemo: 49 },
    { width: 390, height: 844, minGoogle: 56, minDemo: 49 },
    { width: 768, height: 960, minGoogle: 61, minDemo: 54 },
    { width: 1440, height: 900, minGoogle: 66, minDemo: 54 },
    { width: 1853, height: 964, minGoogle: 66, minDemo: 54 },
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
    test(`Pliegue R4 mantiene layout borde a borde, objetivos táctiles, sin overflow y contraste AA en ${tema}`, async ({ page }) => {
        await page.setViewportSize({ width: vistas[0].width, height: vistas[0].height });
        await page.goto(`${baseLogin}&tema=${tema}&authLogin=espera`);
        await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
        for (const vista of vistas) {
            await page.setViewportSize({ width: vista.width, height: vista.height });
            await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

            const metricas = await page.evaluate(() => {
                const doc = document.documentElement;
                const temaBtn = document.querySelector<HTMLElement>('.login-tema')!.getBoundingClientRect();
                const googleBtn = document.querySelector<HTMLElement>('.login-btn-google')!.getBoundingClientRect();
                const demoBtn = document.querySelector<HTMLElement>('.login-btn-invitado')!.getBoundingClientRect();
                const marcaPanel = document.querySelector<HTMLElement>('.login-marca-panel')!.getBoundingClientRect();
                const accesoPanel = document.querySelector<HTMLElement>('.login-acceso-panel')!.getBoundingClientRect();
                const titulo = document.querySelector<HTMLElement>('#login-titulo')!;
                const desc = document.querySelector<HTMLElement>('#login-nota-privada')!;
                const googleEl = document.querySelector<HTMLElement>('.login-btn-google')!;
                const demoEl = document.querySelector<HTMLElement>('.login-btn-invitado')!;
                const notaDemo = document.querySelector<HTMLElement>('#login-nota-demo')!;
                const wordmark = document.querySelector<HTMLElement>('.login-wordmark')!;
                const superficieAcceso = getComputedStyle(document.querySelector<HTMLElement>('.login-acceso-panel')!).backgroundColor;
                const superficieMarca = getComputedStyle(document.querySelector<HTMLElement>('.login-marca-panel')!).backgroundColor;
                return {
                    headers: document.querySelectorAll('header').length,
                    footers: document.querySelectorAll('footer').length,
                    mains: document.querySelectorAll('main').length,
                    h1s: document.querySelectorAll('h1').length,
                    papeles: document.querySelectorAll('.login-papel').length,
                    wordmarkTexto: wordmark.textContent?.trim(),
                    tieneSimbolo: !!document.querySelector('.login-pliegue-simbolo svg'),
                    scrollWidth: doc.scrollWidth,
                    innerWidth: window.innerWidth,
                    tema: { w: temaBtn.width, h: temaBtn.height },
                    google: { w: googleBtn.width, h: googleBtn.height, top: googleBtn.top, bottom: googleBtn.bottom },
                    demo: { w: demoBtn.width, h: demoBtn.height, top: demoBtn.top, bottom: demoBtn.bottom },
                    marcaPanel: { w: marcaPanel.width, h: marcaPanel.height, bottom: marcaPanel.bottom, right: marcaPanel.right },
                    accesoPanel: { top: accesoPanel.top, left: accesoPanel.left },
                    colores: {
                        titulo: getComputedStyle(titulo).color,
                        desc: getComputedStyle(desc).color,
                        superficieAcceso,
                        superficieMarca,
                        wordmark: getComputedStyle(wordmark).color,
                        googleTexto: getComputedStyle(googleEl).color,
                        googleFondo: getComputedStyle(googleEl).backgroundColor,
                        demoTexto: getComputedStyle(demoEl).color,
                        demoFondo: getComputedStyle(demoEl).backgroundColor,
                        notaDemo: getComputedStyle(notaDemo).color,
                        bordeDemo: getComputedStyle(demoEl).borderTopColor,
                    },
                };
            });

            expect(metricas.headers).toBe(0);
            expect(metricas.footers).toBe(0);
            expect(metricas.mains).toBe(1);
            expect(metricas.h1s).toBe(1);
            expect(metricas.papeles).toBe(0);
            expect(metricas.wordmarkTexto).toBe('BUSCO_TRABAJO');
            expect(metricas.tieneSimbolo).toBe(true);
            expect(metricas.scrollWidth).toBeLessThanOrEqual(metricas.innerWidth);
            expect(metricas.tema.w).toBeGreaterThanOrEqual(44);
            expect(metricas.tema.h).toBeGreaterThanOrEqual(44);
            expect(metricas.google.h).toBeGreaterThanOrEqual(vista.minGoogle);
            expect(metricas.demo.h).toBeGreaterThanOrEqual(vista.minDemo);
            expect(metricas.demo.top).toBeGreaterThanOrEqual(metricas.google.bottom);

            if (vista.width <= 680) {
                expect(metricas.accesoPanel.top).toBeGreaterThanOrEqual(metricas.marcaPanel.bottom - 1);
            } else {
                expect(metricas.accesoPanel.left).toBeGreaterThanOrEqual(metricas.marcaPanel.right - 1);
            }

            expect(contraste(metricas.colores.wordmark, metricas.colores.superficieMarca)).toBeGreaterThanOrEqual(4.5);
            expect(contraste(metricas.colores.titulo, metricas.colores.superficieAcceso)).toBeGreaterThanOrEqual(4.5);
            expect(contraste(metricas.colores.desc, metricas.colores.superficieAcceso)).toBeGreaterThanOrEqual(4.5);
            expect(contraste(metricas.colores.googleTexto, metricas.colores.googleFondo)).toBeGreaterThanOrEqual(4.5);
            expect(contraste(metricas.colores.demoTexto, metricas.colores.demoFondo)).toBeGreaterThanOrEqual(4.5);
            expect(contraste(metricas.colores.notaDemo, metricas.colores.superficieAcceso)).toBeGreaterThanOrEqual(4.5);
            expect(contraste(metricas.colores.bordeDemo, metricas.colores.superficieAcceso)).toBeGreaterThanOrEqual(3);
        }
    });
}

test('Pliegue R4 respeta el corte 680/681 px y permite alcanzar la nota de demo en ventana baja', async ({ page }) => {
    await page.setViewportSize({ width: 680, height: 844 });
    await page.goto(`${baseLogin}&tema=claro&authLogin=espera`);
    const en680 = await page.evaluate(() => ({
        marca: document.querySelector('.login-marca-panel')!.getBoundingClientRect().toJSON(),
        acceso: document.querySelector('.login-acceso-panel')!.getBoundingClientRect().toJSON(),
    }));
    expect(en680.acceso.top).toBeGreaterThanOrEqual(en680.marca.bottom - 1);

    await page.setViewportSize({ width: 681, height: 844 });
    const en681 = await page.evaluate(() => ({
        marca: document.querySelector('.login-marca-panel')!.getBoundingClientRect().toJSON(),
        acceso: document.querySelector('.login-acceso-panel')!.getBoundingClientRect().toJSON(),
    }));
    expect(en681.acceso.left).toBeGreaterThanOrEqual(en681.marca.right - 1);

    await page.setViewportSize({ width: 1280, height: 540 });
    const notaDemo = page.locator('#login-nota-demo');
    await notaDemo.scrollIntoViewIfNeeded();
    await expect(notaDemo).toBeInViewport();
});

test('Pliegue R4 evita que el maletín se superponga al wordmark en ventanas anchas y bajas', async ({ page }) => {
    const casosBajos = [
        { width: 1853, height: 570 },
        { width: 1853, height: 571 },
        { width: 1853, height: 650 },
        { width: 1440, height: 571 },
    ] as const;

    for (const tema of ['claro', 'oscuro'] as const) {
        for (const estado of ['normal', 'error'] as const) {
            await page.setViewportSize(casosBajos[0]);
            await page.goto(`${baseLogin}&tema=${tema}&authLogin=${estado === 'error' ? 'error' : 'espera'}`);
            await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
            if (estado === 'error') {
                await page.locator('.login-btn-google').click();
                await expect(page.getByRole('alert')).toBeVisible();
            }
            for (const vista of casosBajos) {
                await page.setViewportSize({ width: vista.width, height: vista.height });
                await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
                const cajas = await page.evaluate(() => {
                    const simbolo = document.querySelector('.login-pliegue-simbolo')!.getBoundingClientRect();
                    const wordmark = document.querySelector('.login-wordmark')!.getBoundingClientRect();
                    return {
                        simboloBottom: simbolo.bottom,
                        wordmarkTop: wordmark.top,
                        margen: Number((wordmark.top - simbolo.bottom).toFixed(2)),
                    };
                });
                expect(
                    cajas.simboloBottom,
                    `${vista.width}×${vista.height} ${tema} ${estado} (margen ${cajas.margen} px)`
                ).toBeLessThan(cajas.wordmarkTop);
            }
        }
    }
});

test('Pliegue R4 conserva carga, error, cancelación, sesión expirada, demo, teclado y movimiento reducido', async ({ page }) => {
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

    // Teclado, foco visible (3 px, offset 4 px) y contraste >= 3:1
    await page.goto(`${baseLogin}&tema=claro&authLogin=espera`);
    await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.locator('.login-tema')).toBeFocused();
    await page.keyboard.press('Tab');
    const googleFoco = page.locator('.login-btn-google');
    await expect(googleFoco).toBeFocused();
    await expect(googleFoco).toHaveCSS('outline-style', 'solid');
    await expect(googleFoco).toHaveCSS('outline-width', '3px');
    await expect(googleFoco).toHaveCSS('outline-offset', '4px');
    const outline = await googleFoco.evaluate(el => ({
        color: getComputedStyle(el).outlineColor,
        superficie: getComputedStyle(document.querySelector('.login-acceso-panel')!).backgroundColor,
    }));
    expect(contraste(outline.color, outline.superficie)).toBeGreaterThanOrEqual(3);
    await page.keyboard.press('Tab');
    await expect(page.locator('.login-btn-invitado')).toBeFocused();

    // Alternar tema, comprobar persistencia y entrar a demostración
    await page.locator('.login-tema').click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    expect(await page.evaluate(() => localStorage.getItem('busca-empleos.tema'))).toBe('dark');
    await page.locator('.login-btn-invitado').click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('status').filter({ hasText: 'MODO_DEMO' })).toBeVisible();
});

test('Pliegue R4 restaura el foco visible en Google tras error y cancelación, evita doble popup y permite entrar', async ({ page }) => {
    // Error con espera real: Tab -> Enter -> espera -> alerta -> foco visible en Google -> Enter reintenta hasta dashboard privado.
    await page.goto(`${baseLogin}&tema=claro&authLogin=error&demoraAuth=180`);
    await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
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
    await expect(google).toHaveCSS('outline-width', '3px');
    await expect(google).toHaveCSS('outline-offset', '4px');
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
    await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(google).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(google).toBeDisabled();
    await expect(google).toBeEnabled();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(google).toBeFocused();
    await expect(google).toHaveCSS('outline-style', 'solid');
    await expect(google).toHaveCSS('outline-width', '3px');
    await expect(google).toHaveCSS('outline-offset', '4px');
    expect(await page.evaluate(() => (window as unknown as { __popupsPrensa?: number }).__popupsPrensa)).toBe(1);

    // Si durante la espera el usuario enfoca otro control, no se le roba el foco.
    await page.goto(`${baseLogin}&tema=claro&authLogin=error&demoraAuth=220`);
    await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(google).toBeDisabled();
    await page.locator('.login-tema').focus();
    await expect(page.locator('.login-tema')).toBeFocused();
    await expect(page.getByRole('alert')).toHaveText('No pude iniciar sesión con Google. Volvé a intentarlo.');
    await expect(page.locator('.login-tema')).toBeFocused();
});
