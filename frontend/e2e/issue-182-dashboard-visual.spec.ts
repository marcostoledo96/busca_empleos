import { expect, test, type Locator } from '@playwright/test';
import { esperarSincronizadoMesa } from './mesa-interacciones';

const consulta = '/?mesa=1&tabla=1&issue180=1&composicion=1';
const mono = '"JetBrains Mono", "Cascadia Code", monospace';

const css = (elemento: Locator, ...propiedades: string[]) => elemento.evaluate((el, nombres) => {
    const estilo = getComputedStyle(el);
    return nombres.map(nombre => estilo.getPropertyValue(nombre));
}, propiedades);

async function verificarFocoVisible(elemento: Locator) {
    const [estilo, ancho] = await css(elemento, 'outline-style', 'outline-width');
    expect(estilo).toBe('solid');
    expect(parseFloat(ancho)).toBeGreaterThanOrEqual(2);
}

test.beforeEach(async ({ context, page }) => {
    await context.route('**/*', ruta => {
        const { origin, pathname } = new URL(ruta.request().url());
        return origin === 'http://127.0.0.1:4350' && !pathname.startsWith('/api') && ruta.request().method() === 'GET'
            ? ruta.continue() : ruta.abort();
    });
    await context.addInitScript(() => localStorage.setItem('busca-empleos.tema', 'light'));
    await page.clock.setFixedTime(new Date('2026-10-19T12:00:00.000Z'));
});

test('Dashboard: identidad exacta de master en bordes estructurales, título y acciones', async ({ page }) => {
    await page.goto(consulta);
    await esperarSincronizadoMesa(page);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect(await page.evaluate(() => document.fonts.check('11px "JetBrains Mono"'))).toBe(true);
    const shell = page.getByRole('navigation', { name: 'Navegación principal' });
    const menu = page.getByRole('button', { name: 'Abrir menú de navegación' });
    const titulo = page.getByRole('heading', { name: 'Mesa de revisión', exact: true });
    const extraer = page.getByRole('button', { name: 'Extraer ofertas', exact: true });
    const evaluar = page.getByRole('button', { name: 'Evaluar ofertas pendientes con IA' });
    const operaciones = page.getByRole('button', { name: 'Operaciones', exact: true });
    const filtros = page.getByRole('button', { name: 'Filtros', exact: true });
    const sincronizar = page.locator('.mesa-sincronizacion summary').filter({ hasText: 'Sincronizado' });
    const reevaluar = page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' });
    await expect(titulo).toHaveText('OFERTAS_DISPONIBLES');
    for (const oscuro of [false, true]) {
        if (oscuro) await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
        for (const width of [1440, 1221, 1220, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            expect.soft(await css(page.getByRole('banner'), 'border-bottom-width')).toEqual(['2px']);
            if (width > 1220) {
                await expect(shell).toBeVisible();
                expect.soft(await css(shell, 'border-right-width')).toEqual(['2px']);
            } else {
                await expect(menu).toBeVisible();
                await expect(shell).toBeHidden();
            }
            expect.soft(await css(titulo, 'text-transform', 'font-weight')).toEqual(['uppercase', '700']);
            if (width === 1440) {
                expect.soft(await css(titulo, 'font-size', 'border-left-width')).toEqual(['40px', '8px']);
            }
            for (const [nombre, control] of Object.entries({ extraer, evaluar, operaciones, filtros, reevaluar })) {
                expect.soft(await css(control, 'font-family', 'font-size', 'text-transform', 'border-top-width', 'border-radius'), nombre)
                    .toEqual([mono, '11px', 'uppercase', '1px', '2px']);
                expect.soft((await control.boundingBox())!.height, nombre).toBe(44);
            }
            expect.soft(await css(sincronizar, 'font-family', 'font-size')).toEqual([mono, '11px']);
            const padEsperado = width >= 1400 ? ['6.4px', '4px', '4px']
                : width <= 760 ? ['6.4px', '6px', '7px'] : ['6.4px', '14px', '7px'];
            expect.soft(await css(extraer, 'padding-block-start', 'padding-inline-start', 'column-gap'), `extraer ${width}px`).toEqual(padEsperado);
            expect.soft(await css(evaluar, 'font-weight', 'background-color', 'color')).toEqual(oscuro
                ? ['700', 'rgb(255, 255, 255)', 'rgb(26, 28, 28)'] : ['700', 'rgb(0, 0, 0)', 'rgb(255, 255, 255)']);
            expect((await extraer.boundingBox())!.y).toBe((await evaluar.boundingBox())!.y);
            for (const control of [extraer, evaluar, operaciones, filtros, sincronizar, reevaluar]) {
                await expect(control).toBeInViewport({ ratio: 1 });
            }
        }
    }
    await page.keyboard.press('Tab');
    await sincronizar.focus();
    await verificarFocoVisible(sincronizar);
    await page.keyboard.press('Enter');
    await expect(page.getByText(/^Fecha de corte:/)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Enter');
    await expect(sincronizar).toBeFocused();
});

test('Dashboard: la marca del lateral y la cabecera conservan la tipografía de master', async ({ page }) => {
    await page.goto(consulta);
    const lateral = page.getByRole('navigation', { name: 'Navegación principal' });
    const marca = async (zona: Locator) => {
        const titulo = zona.locator('.sidebar-titulo');
        const glifos = zona.locator('.sidebar-titulo > span');
        await expect(glifos).toHaveText(['|', 'BUSCO_TRABAJO']);
        expect.soft(await css(titulo, 'font-weight', 'text-transform', 'font-size')).toEqual(['700', 'uppercase', '20px']);
        await expect(zona.locator('.sidebar-titulo img')).toBeVisible();
    };
    await marca(lateral);
    await page.setViewportSize({ width: 320, height: 900 });
    const abrir = page.getByRole('button', { name: 'Abrir menú de navegación' });
    await abrir.click();
    const compacto = page.getByRole('dialog', { name: 'Menú de navegación' });
    await marca(compacto);
    expect(await compacto.evaluate(el => el.scrollWidth === el.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(abrir).toBeFocused();
});

test('Dashboard: ámbitos con borde, conteo y selección; chips de evaluación exactos de master', async ({ page }) => {
    await page.goto(consulta);
    const ambitos = page.getByRole('group', { name: 'Ámbito de seguimiento' }).getByRole('button');
    await expect(ambitos).toHaveText(['Ofertas 9', 'Mis postulaciones 1', 'Descartadas manualmente 0']);
    for (const oscuro of [false, true]) {
        if (oscuro) await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
        for (const width of [1440, 1366, 1024, 768, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            const filas = page.locator('.vista-desktop:visible tbody > tr, .vista-mobile:visible article');
            await expect(filas).toHaveCount(9);
            for (const boton of await ambitos.all()) {
                expect.soft(await css(boton, 'font-family', 'font-size', 'border-width', 'border-radius')).toEqual([mono, '12px', '1px', '2px']);
                expect((await boton.boundingBox())!.height, `${width}px: ${await boton.innerText()}`).toBeGreaterThanOrEqual(44);
            }
            const activa = ambitos.first();
            await expect(activa).toHaveAttribute('aria-pressed', 'true');
            const primario = oscuro ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)';
            expect.soft(await css(activa, 'font-weight', 'border-top-color', 'box-shadow')).toEqual([
                '700', primario, `${primario} 0px -2px 0px 0px inset`,
            ]);
            const chips = filas.locator('.tag-estado');
            for (const [texto, clase, claro, noche] of [
                ['Aprobada', 'check-circle', 'rgb(21, 128, 61)', 'rgb(114, 255, 112)'],
                ['Rechazada', 'times-circle', 'rgb(220, 38, 38)', 'rgb(248, 113, 113)'],
                ['Sin evaluar', 'minus', 'rgb(180, 83, 9)', 'rgb(251, 191, 36)'],
                ['Fallo técnico', 'exclamation-triangle', 'rgb(100, 116, 139)', 'rgb(198, 198, 198)'],
            ]) {
                const chip = chips.getByText(texto, { exact: true }).first();
                await expect(chip.locator(`i.pi-${clase}`)).toBeVisible();
                const color = oscuro ? noche : claro;
                expect.soft(await css(chip, 'font-family', 'font-size', 'border-width', 'border-radius', 'color', 'border-top-color', 'column-gap'))
                    .toEqual([mono, '9px', '1px', '2px', color,
                        texto === 'Fallo técnico' ? (oscuro ? 'rgb(71, 71, 71)' : 'rgb(226, 232, 240)') : color, '7px']);
            }
        }
    }
    await page.keyboard.press('Tab');
    await ambitos.nth(1).focus();
    await verificarFocoVisible(ambitos.nth(1));
    await page.keyboard.press('Enter');
    await expect(ambitos.nth(1)).toHaveAttribute('aria-pressed', 'true');
    await expect(ambitos.first()).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.vista-mobile article')).toHaveCount(1);
});

test('Dashboard: Adzuna cabe sin invadir Evaluación y comparte el estilo de plataforma de master', async ({ page }) => {
    await page.goto('/?mesa=1&detalle=adzuna');
    const titulo = 'Frontend Angular · anuncio sintético de Adzuna';
    for (const width of [1440, 991, 990, 320]) {
        await page.setViewportSize({ width, height: 900 });
        const filas = page.locator('.vista-desktop:visible tbody > tr, .vista-mobile:visible article');
        const registro = filas.filter({ hasText: titulo });
        const etiqueta = registro.getByRole('link', { name: 'Adzuna', exact: true });
        const otra = filas.filter({ hasText: 'Segunda oferta sintética' }).getByText('LINKEDIN', { exact: true });
        for (const oscuro of [false, true]) {
            if (oscuro) await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
            await expect(page.locator('html')).toHaveClass(oscuro ? /\bdark\b/ : /^(?!.*\bdark\b).*$/);
            await page.mouse.move(0, 0);
            expect.soft(await css(etiqueta, 'font-family', 'font-size', 'font-weight', 'min-height', 'padding', 'border-width', 'border-radius', 'align-items', 'vertical-align', 'text-decoration-line'))
                .toEqual([mono, '9px', '700', '23px', '3.2px 8px', '1px', '2px', 'center', 'middle', 'none']);
            expect.soft(await css(etiqueta, 'background-color', 'color', 'border-top-color')).toEqual(await css(otra, 'background-color', 'color', 'border-top-color'));
            const caja = (await etiqueta.boundingBox())!;
            expect(caja.width).toBeGreaterThanOrEqual(116);
            expect.soft(caja.height).toBe(23);
            expect.soft((await otra.boundingBox())!.height).toBe(23);
            expect.soft(await etiqueta.evaluate(el => {
                const grupo = el.closest('td, .card-oferta__meta')!.getBoundingClientRect();
                const enlace = el.getBoundingClientRect();
                return enlace.left >= grupo.left && enlace.right <= grupo.right;
            })).toBe(true);
            expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
            await expect(etiqueta).toHaveAttribute('href', 'https://www.adzuna.co.uk');
            await expect(etiqueta).toHaveAttribute('target', '_blank');
            await expect(etiqueta).toHaveAttribute('rel', 'noopener noreferrer');
            const original = registro.getByRole('link', { name: `Ver original de ${titulo}`, exact: true });
            const detalle = registro.getByRole('button', { name: `Ver detalle de ${titulo}`, exact: true });
            await expect(original.locator('.pi-external-link')).toBeVisible();
            await expect(original).toHaveAttribute('href', 'https://example.invalid/ofertas/501');
            expect.soft(await css(original, 'text-decoration-line', 'border-top-width')).toEqual(['none', '1px']);
            if (width > 990) {
                await expect(original.getByText('Ver original', { exact: true })).toBeHidden();
                expect.soft((await detalle.boundingBox())!.y).toBe((await original.boundingBox())!.y);
                if (width === 1440) await expect(detalle.locator('.pi-file')).toBeVisible();
            } else {
                await expect(original).toHaveText('Ver original');
            }
            await page.keyboard.press('Tab');
            for (const enlace of [etiqueta, original]) {
                await enlace.focus();
                await expect(enlace).toBeFocused();
                await verificarFocoVisible(enlace);
            }
            if (oscuro) await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
        }
    }
});

test('Dashboard: el panel de filtros conserva la distribución flex de master en 760, 390 y 320 px', async ({ page }) => {
    await page.goto(consulta);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.getByRole('button', { name: 'Filtros', exact: true }).click();
    const grupo = page.locator('.mesa-filtros .resultados__principales');
    const botones = grupo.getByRole('button');
    await expect(botones).toHaveCount(4);
    for (const width of [760, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(page.locator('.contenido-principal')).toHaveCSS('margin-left', '0px');
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        expect.soft(await css(grupo, 'display', 'flex-wrap'), `${width}px`).toEqual(['flex', 'wrap']);
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${width}px overflow`).toBe(width);
        if (width === 760) {
            expect((await grupo.boundingBox())!.height).toBe(44);
            const ys = await Promise.all((await botones.all()).map(async b => (await b.boundingBox())!.y));
            expect(new Set(ys).size).toBe(1);
        }
    }
});
