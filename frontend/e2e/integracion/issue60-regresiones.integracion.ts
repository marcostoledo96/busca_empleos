import { test, expect } from '@playwright/test';

for (const ancho of [320, 360, 1440]) {
    test(`shell sin fuente remota conserva blancos de interacción ${ancho}`, async ({ page, context }, info) => {
        await context.route('**/*', ruta => {
            if (new URL(ruta.request().url()).origin === 'http://127.0.0.1:4357') return ruta.continue();
            throw new Error(`Red externa inesperada: ${ruta.request().url()}`);
        });
        await page.setViewportSize({ width: ancho, height: 900 });
        await page.goto('/preferencias?tema=oscuro');
        await expect(page.getByRole('heading', { name: 'Preferencias de búsqueda', exact: true })).toBeVisible();
        const marca = page.locator('.sidebar-titulo:visible img');
        await expect(marca).toHaveCount(1);
        await expect(marca).toHaveAttribute('src', 'favicon-oscuro-32.png');
        await expect.poll(() => marca.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(32);
        // Reproduzco la ausencia de Material Symbols sin depender de una descarga de Google.
        await page.addStyleTag({ content: '.material-symbols-outlined { font-family: monospace !important; }' });
        const guardar = page.getByRole('button', { name: 'Guardar preferencias', exact: true });
        await expect(guardar).toHaveText('GUARDAR PREFERENCIAS');
        await expect(guardar.locator('.pi-save[aria-hidden="true"]')).toHaveCount(1);
        if (ancho < 768) await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
        const enlaces = page.locator('.sidebar-enlace');
        await expect(enlaces.nth(0)).toHaveText('DASHBOARD');
        await expect(enlaces.nth(1)).toHaveText('PREFERENCIAS');
        await expect(enlaces.nth(0).locator('.pi-th-large[aria-hidden="true"]')).toHaveCount(1);
        await expect(enlaces.nth(1).locator('.pi-cog[aria-hidden="true"]')).toHaveCount(1);
        await page.screenshot({ path: `../docs/evidencias/issue-60/capturas/issue60-audit-sidebar-${ancho}.png` });
        if (ancho < 768) await page.keyboard.press('Escape');
        await guardar.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `../docs/evidencias/issue-60/capturas/issue60-audit-guardar-${ancho}.png` });
        await page.evaluate(() => scrollTo(0, 0));
        await page.evaluate(() => document.fonts.ready);
        expect(await page.evaluate(() => document.fonts.check('20px primeicons'))).toBe(true);
        const geometria = await page.locator('.topbar').evaluate(barra => ({
            titulo: barra.querySelector('.topbar-seccion, .sidebar-titulo')!.getBoundingClientRect().toJSON(),
            controles: [...barra.querySelectorAll<HTMLElement>('.topbar-hamburger, .topbar-btn')]
                .filter(boton => boton.getClientRects().length > 0).map(boton => {
                    const r = boton.getBoundingClientRect();
                    return { nombre: boton.getAttribute('aria-label'), ...r.toJSON(),
                        centroRecibe: boton.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
                        iconoContenido: [...boton.children].every(icono => {
                            const i = icono.getBoundingClientRect();
                            return i.left >= r.left && i.right <= r.right;
                        }) };
                }),
        }));
        await info.attach('geometria-sin-fuente', { body: JSON.stringify(geometria, null, 4), contentType: 'application/json' });
        console.log(JSON.stringify({ ancho, geometria }));
        expect(geometria.controles.map(boton => boton.nombre)).toEqual(ancho < 768
            ? ['Abrir menú de navegación', 'Cambiar tema visual'] : ['Cambiar tema visual']);
        if (ancho < 768) expect(geometria.controles[0].right).toBeLessThanOrEqual(geometria.titulo.left);
        expect(geometria.titulo.right).toBeLessThanOrEqual(geometria.controles.at(-1)!.left);
        for (const boton of geometria.controles) {
            expect(boton.x + boton.width).toBeLessThanOrEqual(ancho);
            expect(boton.width).toBeGreaterThanOrEqual(44);
            expect(boton.centroRecibe).toBe(true);
            expect(boton.iconoContenido).toBe(true);
        }
        const tema = page.getByRole('button', { name: 'Cambiar tema visual' });
        await tema.click();
        await expect(page.locator('html')).not.toHaveClass(/dark/);
        await expect(tema.locator('.pi-moon')).toBeVisible();
        await expect(marca).toHaveAttribute('src', 'favicon-claro-32.png');
        await expect.poll(() => marca.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(32);
        if (ancho < 768) {
            await expect(page.locator('.topbar .sidebar-titulo')).toHaveText('|BUSCO_TRABAJO');
        } else {
            await expect(page.locator('.topbar-seccion')).toHaveText('PREFERENCIAS');
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath(`shell-${ancho}.png`), fullPage: false });
        const lateral = page.locator('#menu-navegacion');
        const dashboard = lateral.getByRole('link', { name: 'DASHBOARD', exact: true });
        const preferencias = lateral.getByRole('link', { name: 'PREFERENCIAS', exact: true });
        const cv = lateral.getByRole('link', { name: 'MI CV', exact: true });
        const salir = lateral.getByRole('button', { name: 'Cerrar sesión', exact: true });
        if (ancho < 768) {
            await page.getByRole('button', { name: 'Abrir menú de navegación' }).press('Enter');
        } else {
            await dashboard.focus();
        }
        await expect(dashboard).toBeFocused();
        for (const siguiente of [preferencias, cv, salir]) {
            await page.keyboard.press('Tab');
            await expect(siguiente).toBeFocused();
        }
        for (const anterior of [cv, preferencias]) {
            await page.keyboard.press('Shift+Tab');
            await expect(anterior).toBeFocused();
        }
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await expect(salir).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page).toHaveURL(/\/login$/);
    });
}
