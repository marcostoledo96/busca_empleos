import { expect, test, type Locator } from '@playwright/test';
import { esperarSincronizadoMesa } from './mesa-interacciones';

const consulta = '/?mesa=1&tabla=1&issue180=1&composicion=1';
const inter = 'Inter, system-ui, sans-serif';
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

test('Dashboard: bordes estructurales y jerarquía de acciones', async ({ page }) => {
    await page.goto(consulta);
    await esperarSincronizadoMesa(page);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect(await page.evaluate(() => document.fonts.check('11px "JetBrains Mono"'))).toBe(true);
    const shell = page.getByRole('navigation', { name: 'Navegación principal' });
    const menu = page.getByRole('button', { name: 'Abrir menú de navegación' });
    const titulo = page.getByRole('heading', { name: 'Mesa de revisión', exact: true });
    const extraer = page.getByRole('button', { name: 'Extraer ofertas', exact: true });
    const evaluar = page.getByRole('button', { name: 'Evaluar pendientes', exact: true });
    const operaciones = page.getByRole('button', { name: 'Más operaciones', exact: true });
    const filtros = page.getByRole('button', { name: 'Filtros', exact: true });
    const sincronizar = page.locator('.mesa-sincronizacion summary').filter({ hasText: 'Sincronizado' });
    const reevaluar = page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' });
    await expect(titulo).toHaveText('OFERTAS_DISPONIBLES');
    for (const oscuro of [false, true]) {
        if (oscuro) await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
        for (const [width, tamano] of [[1440, '30.24px'], [1221, '25.641px'], [1220, '25.62px'], [390, '23.4px'], [320, '20px']] as const) {
            await page.setViewportSize({ width, height: 900 });
            // Al volver de móvil a escritorio, el lateral puede aparecer antes de que se recalcule el título.
            await expect(titulo).toHaveCSS('font-size', tamano);
            await expect(page.locator('.contenido-principal')).toHaveCSS('margin-left', width > 1220 ? '256px' : '0px');
            await page.evaluate(() => document.fonts.ready.then(() => undefined));
            expect.soft(await css(page.getByRole('banner'), 'border-bottom-width')).toEqual(['2px']);
            if (width > 1220) {
                await expect(shell).toBeVisible();
                expect.soft(await css(shell, 'border-right-width')).toEqual(['2px']);
            } else {
                await expect(menu).toBeVisible();
                await expect(shell).toBeHidden();
            }
            expect.soft(await css(titulo, 'text-transform', 'font-weight')).toEqual(['uppercase', '750']);
            if (width === 1440) {
                expect.soft(await css(page.locator('.indice-title'), 'border-left-width')).toEqual(['6px']);
            }
            for (const [nombre, control] of Object.entries({ extraer, evaluar, operaciones, filtros, reevaluar })) {
                expect.soft(await css(control, 'border-top-width', 'border-radius'), nombre).toEqual(['1px', '2px']);
                expect.soft((await control.boundingBox())!.height, nombre).toBeGreaterThanOrEqual(44);
            }
            expect.soft(await css(extraer, 'font-family')).toEqual([inter]);
            expect.soft(await css(reevaluar, 'font-family')).toEqual([mono]);
            expect.soft(await css(sincronizar, 'font-family', 'font-size')).toEqual([mono, width <= 365 ? '10px' : '11px']);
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

test('Dashboard: la marca del lateral y la cabecera aplican R7 (peso 780 y maletín a derecha)', async ({ page }) => {
    await page.goto(consulta);
    const lateral = page.getByRole('navigation', { name: 'Navegación principal' });
    const marca = async (zona: Locator) => {
        const titulo = zona.locator('.sidebar-titulo');
        const glifos = zona.locator('.sidebar-titulo > span');
        await expect(glifos).toHaveText(['|', 'BUSCO_TRABAJO']);
        expect.soft(await css(titulo, 'font-weight', 'text-transform')).toEqual(['780', 'uppercase']);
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

test('Dashboard: ámbitos con línea activa, conteo y selección; decisiones con icono y borde', async ({ page }) => {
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
                await expect(boton).toHaveCSS('font-size', width <= 365 ? '11px' : width <= 760 ? '12px' : '14px');
                expect.soft(await css(boton, 'font-family', 'border-width', 'border-radius')).toEqual([inter, '0px', '0px']);
                expect((await boton.boundingBox())!.height, `${width}px: ${await boton.innerText()}`).toBeGreaterThanOrEqual(44);
            }
            const activa = ambitos.first();
            await expect(activa).toHaveAttribute('aria-pressed', 'true');
            const primario = oscuro ? 'rgb(244, 243, 239)' : 'rgb(19, 19, 19)';
            const subrayado = oscuro ? 'rgb(168, 182, 197)' : 'rgb(19, 19, 19)';
            expect.soft(await css(activa, 'font-weight', 'color', 'box-shadow')).toEqual([
                '700', primario, `${subrayado} 0px -3px 0px 0px inset`,
            ]);
            const cabecera = page.locator(width > 990 ? '.vista-desktop thead th' : '.mesa-lista-cabecera');
            await expect(cabecera.first()).toHaveCSS('background-color', oscuro ? 'rgb(35, 40, 46)' : 'rgb(22, 22, 22)');
            await expect(cabecera.first()).toHaveCSS('color', oscuro ? 'rgb(244, 243, 239)' : 'rgb(255, 255, 255)');
            if (width > 990) {
                const iconos = cabecera.locator('p-sorticon svg');
                await expect(iconos.first()).toBeVisible();
                for (const icono of await iconos.all()) await expect(icono).toHaveCSS('color', 'rgb(255, 255, 255)');
            }
            const chips = filas.locator('.tag-estado');
            for (const [texto, clase, claro, noche] of [
                ['Aprobada', 'check-circle', 'rgb(6, 101, 68)', 'rgb(131, 222, 178)'],
                ['Rechazada', 'times-circle', 'rgb(164, 44, 54)', 'rgb(255, 157, 162)'],
                ['Sin evaluar', 'minus', 'rgb(136, 80, 9)', 'rgb(244, 196, 122)'],
                ['Fallo técnico', 'exclamation-triangle', 'rgb(81, 81, 81)', 'rgb(193, 200, 208)'],
            ]) {
                const chip = chips.getByText(texto, { exact: true }).first();
                await expect(chip.locator(`i.pi-${clase}`)).toBeVisible();
                const color = oscuro ? noche : claro;
                expect.soft(await css(chip, 'font-family', 'font-size', 'border-width', 'border-radius', 'color', 'border-top-color', 'column-gap'))
                    .toEqual([inter, '11px', '1px', '2px', color,
                        texto === 'Fallo técnico' ? (oscuro ? 'rgb(66, 73, 83)' : 'rgb(216, 216, 214)') : color, '5px']);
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

test('Dashboard: Adzuna cabe sin invadir Evaluación y comparte el ritmo de las plataformas', async ({ page }) => {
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
                .toEqual([mono, '11px', width <= 768 ? '750' : '700', '24px', '0px', '1px', '2px', 'center', 'middle', 'none']);
            expect.soft(await css(otra, 'font-family', 'font-size', 'font-weight')).toEqual([mono, '11px', width <= 768 ? '750' : '700']);
            expect.soft(await css(etiqueta, 'background-color', 'column-gap', 'border-top-color'))
                .toEqual(['rgba(0, 0, 0, 0)', '5px', 'rgba(0, 0, 0, 0)']);
            expect(await etiqueta.evaluate(el => {
                const nombre = document.createRange();
                nombre.selectNodeContents(el);
                return nombre.getBoundingClientRect().left - el.getBoundingClientRect().left;
            })).toBe(1);
            expect(await etiqueta.evaluate(el => {
                const flecha = getComputedStyle(el, '::after');
                return [flecha.content, flecha.width, flecha.height];
            })).toEqual(['""', '10px', '10px']);
            const caja = (await etiqueta.boundingBox())!;
            expect(caja.width).toBeLessThanOrEqual(width > 990 ? 96 : 116);
            expect(caja.width).toBeGreaterThan(40);
            expect.soft(caja.height).toBe(24);
            expect.soft((await otra.boundingBox())!.height).toBe(23);
            expect.soft(await etiqueta.evaluate(el => {
                const grupo = el.closest('td, .card-oferta__meta')!.getBoundingClientRect();
                const enlace = el.getBoundingClientRect();
                return enlace.left >= grupo.left && enlace.right <= grupo.right
                    && enlace.top >= grupo.top && enlace.bottom <= grupo.bottom;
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
                await expect(registro.locator('td.columna-plataforma')).toHaveCSS('width', '96px');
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

for (const tema of ['claro', 'oscuro']) {
    test(`Dashboard: cinco accesos de evaluación permanentes en 760, 390 y 320 px en ${tema}`, async ({ page }) => {
        await page.goto(consulta);
        if (tema === 'oscuro') await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
        await expect(page.locator('html')).toHaveClass(tema === 'oscuro' ? 'dark' : '');
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const grupo = page.locator('.indice-states');
        const botones = grupo.getByRole('button');
        await expect(botones).toHaveCount(5);
        for (const width of [760, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await expect(page.locator('.contenido-principal')).toHaveCSS('margin-left', '0px');
            await page.evaluate(() => document.fonts.ready.then(() => undefined));
            expect.soft(await css(grupo, 'display'), `${width}px`).toEqual(['grid']);
            expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${width}px overflow`).toBe(width);
            const cajas = await botones.evaluateAll(elementos => elementos.map(b => {
                const { x, y, width, height } = b.getBoundingClientRect();
                return { x, y, width, height };
            }));
            for (const caja of cajas) expect(caja.height).toBeGreaterThanOrEqual(44);
            // Todas ocupa el ancho completo; por debajo de 308px internos (320px viewport) los cinco estados se apilan en 1 columna.
            if (width === 320) {
                expect(cajas[0].width).toBe(cajas[1].width);
            } else {
                expect(cajas[0].width).toBeGreaterThan(cajas[1].width);
            }
            if (width === 760) {
                expect(new Set(cajas.slice(1).map(c => c.y)).size).toBe(1);
            } else if (width === 390) {
                expect(new Set(cajas.slice(1).map(c => c.y)).size).toBe(2);
            } else {
                expect(new Set(cajas.slice(1).map(c => c.y)).size).toBe(4);
            }
        }
    });
}
