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
    const evaluar = page.getByRole('button', { name: 'Evaluar ofertas pendientes con IA' });
    const operaciones = page.getByRole('button', { name: 'Operaciones', exact: true });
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
                expect.soft(await css(titulo, 'font-size', 'border-left-width')).toEqual(['30.24px', '6px']);
            }
            for (const [nombre, control] of Object.entries({ extraer, evaluar, operaciones, filtros, reevaluar })) {
                expect.soft(await css(control, 'font-family', 'font-size', 'text-transform', 'border-top-width', 'border-radius'), nombre)
                    .toEqual(nombre === 'reevaluar' ? [mono, '11px', 'uppercase', '1px', '2px']
                        : [inter, width > 365 ? '13px' : nombre === 'extraer' ? '10px' : nombre === 'evaluar' ? '12px' : '11px', 'none', '1px', '2px']);
                expect.soft((await control.boundingBox())!.height, nombre).toBe(44);
            }
            expect.soft(await css(sincronizar, 'font-family', 'font-size')).toEqual([mono, width <= 365 ? '10px' : '11px']);
            const padEsperado = width <= 365 ? ['6.4px', '3px', '4px']
                : ['6.4px', width <= 990 ? '8px' : '12px', '6px'];
            expect.soft(await css(extraer, 'padding-block-start', 'padding-inline-start', 'column-gap'), `extraer ${width}px`).toEqual(padEsperado);
            expect.soft(await css(evaluar, 'font-weight', 'background-color', 'color')).toEqual(oscuro
                ? ['610', 'rgb(255, 255, 255)', 'rgb(19, 19, 19)'] : ['610', 'rgb(19, 19, 19)', 'rgb(255, 255, 255)']);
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
            const primario = oscuro ? 'rgb(255, 255, 255)' : 'rgb(19, 19, 19)';
            expect.soft(await css(activa, 'font-weight', 'color', 'box-shadow')).toEqual([
                '700', primario, `${primario} 0px -3px 0px 0px inset`,
            ]);
            const cabecera = page.locator(width > 990 ? '.vista-desktop thead th' : '.mesa-lista-cabecera');
            await expect(cabecera.first()).toHaveCSS('background-color', 'rgb(22, 22, 22)');
            await expect(cabecera.first()).toHaveCSS('color', 'rgb(255, 255, 255)');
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
                ['Fallo técnico', 'exclamation-triangle', 'rgb(81, 81, 81)', 'rgb(197, 197, 195)'],
            ]) {
                const chip = chips.getByText(texto, { exact: true }).first();
                await expect(chip.locator(`i.pi-${clase}`)).toBeVisible();
                const color = oscuro ? noche : claro;
                expect.soft(await css(chip, 'font-family', 'font-size', 'border-width', 'border-radius', 'color', 'border-top-color', 'column-gap'))
                    .toEqual([inter, '11px', '1px', '2px', color,
                        texto === 'Fallo técnico' ? (oscuro ? 'rgb(65, 65, 65)' : 'rgb(216, 216, 214)') : color, '5px']);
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
                .toEqual([mono, '11px', '700', '24px', '0px', '1px', '2px', 'center', 'middle', 'none']);
            expect.soft(await css(otra, 'font-family', 'font-size', 'font-weight')).toEqual([mono, '11px', '700']);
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
            expect(caja.width).toBe(116);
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
                await expect(registro.locator('td.columna-plataforma')).toHaveCSS('width', '136px');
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
    test(`Dashboard: cuatro filtros flex en 760, 390 y 320 px en ${tema}`, async ({ page }) => {
        await page.goto(consulta);
        if (tema === 'oscuro') await page.getByRole('button', { name: 'Cambiar tema visual' }).click();
        await expect(page.locator('html')).toHaveClass(tema === 'oscuro' ? 'dark' : '');
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.getByRole('button', { name: 'Filtros', exact: true }).click();
        const grupo = page.locator('.mesa-filtros .resultados__principales');
        const botones = grupo.getByRole('button');
        await expect(botones).toHaveCount(4);
        for (const width of [760, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await expect(page.locator('.contenido-principal')).toHaveCSS('margin-left', '0px');
            await page.evaluate(() => document.fonts.ready.then(() => undefined));
            await expect(grupo).toHaveCSS('column-gap', '6px');
            await expect.poll(() => grupo.evaluate(el => el.getAnimations({ subtree: true })
                .filter(a => a instanceof CSSTransition && a.playState === 'running').length)).toBe(0);
            expect.soft(await css(grupo, 'display', 'flex-wrap'), `${width}px`).toEqual(['flex', 'wrap']);
            expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${width}px overflow`).toBe(width);
            // Una sola lectura evita mezclar posiciones de distintos cuadros durante el desplazamiento.
            const cajas = await botones.evaluateAll(elementos => elementos.map(b => {
                const { x, y, width, height } = b.getBoundingClientRect();
                return { x, y, width, height };
            }));
            if (width === 760) {
                expect((await grupo.boundingBox())!.height).toBe(44);
                const ys = cajas.map(c => c.y);
                expect(new Set(ys).size).toBe(1);
            } else {
                const ancho = width === 390 ? 169 : 134;
                expect(cajas.map(c => [c!.x - cajas[0]!.x, c!.y - cajas[0]!.y, c!.width, c!.height])).toEqual([
                    [0, 0, ancho, 44], [ancho + 6, 0, ancho, 44],
                    [0, 50, ancho, 44], [ancho + 6, 50, ancho, 44],
                ]);
            }
        }
    });
}
