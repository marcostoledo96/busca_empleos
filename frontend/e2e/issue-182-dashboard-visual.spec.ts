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

test('Dashboard: bordes estructurales y acciones de master, incluso Evaluar proyectado', async ({ page }) => {
    await page.goto(consulta);
    await esperarSincronizadoMesa(page);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect(await page.evaluate(() => document.fonts.check('11px "JetBrains Mono"'))).toBe(true);
    const shell = page.getByRole('navigation', { name: 'Navegación principal' });
    const menu = page.getByRole('button', { name: 'Abrir menú de navegación' });
    const extraer = page.getByRole('button', { name: 'Extraer ofertas', exact: true });
    const evaluar = page.getByRole('button', { name: 'Evaluar ofertas pendientes con IA' });
    const operaciones = page.getByRole('button', { name: 'Operaciones', exact: true });
    const filtros = page.getByRole('button', { name: 'Filtros', exact: true });
    const sincronizar = page.locator('.mesa-sincronizacion summary').filter({ hasText: 'Sincronizado' });
    const reevaluar = page.getByRole('button', { name: 'Seleccionar ofertas para reevaluar' });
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
            for (const [nombre, control] of Object.entries({ extraer, evaluar, operaciones, filtros, sincronizar, reevaluar })) {
                expect.soft(await css(control, 'font-family', 'font-size', 'text-transform', 'border-top-width'), nombre)
                    .toEqual([mono, '11px', 'uppercase', '1px']);
                expect.soft((await control.boundingBox())!.height, nombre).toBe(44);
            }
            expect.soft(await css(extraer, 'padding-block-start', 'padding-inline-start', 'column-gap')).toEqual(['6.4px', '14px', '7px']);
            expect.soft(await css(evaluar, 'font-weight', 'background-color', 'color')).toEqual(oscuro
                ? ['700', 'rgb(244, 243, 239)', 'rgb(16, 17, 17)'] : ['700', 'rgb(16, 17, 17)', 'rgb(255, 255, 255)']);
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

test('Dashboard: la marca del lateral gana peso sin cambiar la marca superior', async ({ page }) => {
    await page.goto(consulta);
    const lateral = page.getByRole('navigation', { name: 'Navegación principal' });
    const marca = async (zona: Locator) => {
        const glifos = zona.locator('.sidebar-titulo > span');
        await expect(glifos).toHaveText(['|', 'BUSCO_TRABAJO']);
        for (const glifo of await glifos.all()) {
            expect.soft(await css(glifo, 'font-family', 'font-weight', '-webkit-text-stroke-width')).toEqual([mono, '700', '0.55px']);
            await expect(glifo).toBeInViewport({ ratio: 1 });
        }
        expect(await css(zona.locator('.sidebar-titulo img'), '-webkit-text-stroke-width')).toEqual(['0px']);
    };
    await marca(lateral);
    await page.setViewportSize({ width: 320, height: 900 });
    const abrir = page.getByRole('button', { name: 'Abrir menú de navegación' });
    const superior = page.getByRole('banner').getByText('BUSCO_TRABAJO', { exact: true });
    expect(await css(superior, '-webkit-text-stroke-width')).toEqual(['0px']);
    await abrir.click();
    const compacto = page.getByRole('dialog', { name: 'Menú de navegación' });
    await marca(compacto);
    expect(await compacto.evaluate(el => el.scrollWidth === el.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(abrir).toBeFocused();
});

test('Dashboard: ámbitos con borde, conteo y selección; chips de evaluación con jerarquía', async ({ page }) => {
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
                expect.soft(await css(boton, 'font-family', 'font-size', 'border-width')).toEqual([mono, '12px', '1px']);
                expect((await boton.boundingBox())!.height, `${width}px: ${await boton.innerText()}`).toBe(44);
            }
            const activa = ambitos.first();
            await expect(activa).toHaveAttribute('aria-pressed', 'true');
            const primario = oscuro ? 'rgb(244, 243, 239)' : 'rgb(16, 17, 17)';
            expect.soft(await css(activa, 'font-weight', 'border-top-color', 'box-shadow')).toEqual([
                '700', primario, `${primario} 0px -2px 0px 0px inset`,
            ]);
            const chips = filas.locator('.tag-estado');
            for (const [texto, clase, claro, noche] of [
                ['Aprobada', 'check-circle', 'rgb(17, 101, 61)', 'rgb(131, 216, 172)'],
                ['Rechazada', 'times-circle', 'rgb(166, 43, 35)', 'rgb(255, 155, 145)'],
                ['Sin evaluar', 'minus', 'rgb(144, 65, 0)', 'rgb(255, 189, 127)'],
                ['Fallo técnico', 'exclamation-triangle', 'rgb(80, 89, 98)', 'rgb(195, 200, 206)'],
            ]) {
                const chip = chips.getByText(texto, { exact: true }).first();
                await expect(chip.locator(`i.pi-${clase}`)).toBeVisible();
                const color = oscuro ? noche : claro;
                expect.soft(await css(chip, 'font-family', 'font-size', 'border-width', 'border-radius', 'color', 'border-top-color', 'column-gap'))
                    .toEqual([mono, '9px', '1px', '0px', color,
                        texto === 'Fallo técnico' ? (oscuro ? 'rgb(60, 65, 71)' : 'rgb(214, 219, 223)') : color, '7px']);
            }
            if (width > 990) expect.soft(await css(filas.first().locator('td.columna-titulo'), 'padding-block-start')).toEqual(['6px']);
            else expect.soft(await css(filas.first(), 'padding-block-start')).toEqual(['12px']);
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

test('Dashboard: Adzuna cabe al lado de nombres largos y comparte el estilo de plataforma sin perder enlaces', async ({ page }) => {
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
                .toEqual([mono, '11px', '700', '23px', '3.2px 8px', '1px', '0px', 'center', 'middle', 'none']);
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
            const metadatos = registro.locator(width > 990 ? '.titulo-ubicacion' : '.card-oferta__empresa');
            const [interlineado] = await css(metadatos, 'line-height');
            expect.soft(interlineado).toBe('18.85px');
            expect((await metadatos.boundingBox())!.height).toBeGreaterThan(parseFloat(interlineado) * 2);
            await expect(etiqueta).toHaveAttribute('href', 'https://www.adzuna.co.uk');
            await expect(etiqueta).toHaveAttribute('target', '_blank');
            await expect(etiqueta).toHaveAttribute('rel', 'noopener noreferrer');
            const original = registro.getByRole('link', { name: `Ver original de ${titulo}`, exact: true });
            await expect(original).toHaveText('Ver original');
            await expect(original.locator('.pi-external-link')).toBeVisible();
            await expect(original).toHaveAttribute('href', 'https://example.invalid/ofertas/501');
            expect.soft(await css(original, 'text-decoration-line', 'border-top-width')).toEqual(['none', '1px']);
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
