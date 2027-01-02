import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { esperarSincronizadoMesa } from './mesa-interacciones';

const dirCapturas = process.env['CAPTURAS_213_DIR'];
const anchos = [1440, 1280, 1024, 991, 990, 769, 768, 390, 320] as const;

if (dirCapturas) {
    mkdirSync(dirCapturas, { recursive: true });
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

async function fijarTema(page: Page, oscuro: boolean) {
    const actual = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    if (actual !== oscuro) {
        await page.getByRole('button', { name: 'Cambiar tema visual', exact: true }).click();
    }
    await expect(page.locator('html')).toHaveClass(oscuro ? /\bdark\b/ : /^(?!.*\bdark\b).*$/);
}

async function verificarMarcoDialogoIndice(dlg: Locator, oscuro: boolean) {
    const estilos = await dlg.evaluate(el => {
        const dialog = getComputedStyle(el);
        const header = getComputedStyle(el.querySelector('.p-dialog-header')!);
        const content = getComputedStyle(el.querySelector('.p-dialog-content')!);
        return {
            borderTopWidth: dialog.borderTopWidth,
            borderTopColor: dialog.borderTopColor,
            borderRadius: dialog.borderRadius,
            backgroundColor: dialog.backgroundColor,
            headerPaddingTop: header.paddingTop,
            headerPaddingLeft: header.paddingLeft,
            headerBorderBottomWidth: header.borderBottomWidth,
            headerBorderBottomColor: header.borderBottomColor,
            contentPaddingTop: content.paddingTop,
            contentPaddingLeft: content.paddingLeft,
        };
    });
    expect(estilos.borderTopWidth).toBe('3px');
    expect(estilos.borderTopColor).toBe(oscuro ? 'rgb(244, 243, 239)' : 'rgb(23, 25, 25)');
    expect(estilos.borderRadius).toBe('0px');
    expect(estilos.backgroundColor).toBe(oscuro ? 'rgb(25, 28, 32)' : 'rgb(255, 255, 255)');
    expect(estilos.headerPaddingTop).toBe('12px');
    expect(estilos.headerPaddingLeft).toBe('15px');
    expect(estilos.headerBorderBottomWidth).toBe('1px');
    expect(estilos.headerBorderBottomColor).toBe(oscuro ? 'rgb(89, 99, 110)' : 'rgb(118, 126, 134)');
    expect(estilos.contentPaddingTop).toBe('12px');
    expect(estilos.contentPaddingLeft).toBe('15px');
}

test('#213: matriz visual, marca R7, estados R5/R6, columnas R3 y Fichas R7 en 9 anchos × 2 temas', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto('/?mesa=1&tabla=1&fuentes213=1&composicion=1');
    await esperarSincronizadoMesa(page);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    for (const width of anchos) {
        await page.setViewportSize({ width, height: 900 });
        for (const oscuro of [false, true]) {
            await fijarTema(page, oscuro);
            await page.evaluate(() => {
                (document.activeElement as HTMLElement | null)?.blur?.();
                window.scrollTo({ top: 0, behavior: 'instant' });
            });

            // Sin desborde horizontal
            const { scrollWidth, innerWidth } = await page.evaluate(() => ({
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
            }));
            expect(scrollWidth, `overflow en ${width}px ${oscuro ? 'oscuro' : 'claro'}`).toBe(innerWidth);

            // Marca R7 en lateral (>1220) o cabecera compacta (<=1220)
            const marca = page.locator(width > 1220 ? '.sidebar .sidebar-titulo' : '.topbar--compacta .sidebar-titulo');
            await expect(marca).toBeVisible();
            const datosMarca = await marca.evaluate(el => {
                const img = el.querySelector('img')!;
                const imgRect = img.getBoundingClientRect();
                const textRect = el.lastElementChild!.getBoundingClientRect();
                const st = getComputedStyle(el);
                const imgSt = getComputedStyle(img);
                const spanSt = getComputedStyle(el.querySelector('span')!);
                return {
                    fontWeight: st.fontWeight,
                    textTransform: spanSt.transform,
                    imgW: imgRect.width,
                    imgH: imgRect.height,
                    imgTransform: imgSt.transform,
                    imgFilter: imgSt.filter,
                    derecha: imgRect.x > textRect.right - 1,
                };
            });
            expect(datosMarca.fontWeight).toBe('780');
            expect(datosMarca.textTransform).toBe('matrix(1, 0, 0, 1, -3, 0)');
            expect(datosMarca.imgW).toBe(24);
            expect(datosMarca.imgH).toBe(24);
            expect(datosMarca.imgTransform).toBe('matrix(1, 0, 0, 1, 0, -3)');
            expect(datosMarca.imgFilter).toContain('marca-maletin-refuerzo');
            expect(datosMarca.derecha).toBe(true);

            // Cinco botones permanentes de estado: icono = texto = cifra = borde, >=44px, fondo neutro
            const botonesEstado = page.locator('.indice-states button[data-indice-filter]');
            await expect(botonesEstado).toHaveCount(5);
            await expect(botonesEstado.first().locator('.indice-state-icon')).toHaveCSS(
                'color',
                oscuro ? 'rgb(213, 223, 232)' : 'rgb(52, 68, 84)'
            );
            const estadosInfo = await botonesEstado.evaluateAll(btns => btns.map(btn => {
                const s = getComputedStyle(btn);
                const icon = btn.querySelector('.indice-state-icon')!;
                const name = btn.querySelector('.indice-state-name')!;
                const counter = btn.querySelector('.indice-counter')!;
                const r = btn.getBoundingClientRect();
                return {
                    id: btn.getAttribute('data-indice-filter'),
                    color: s.color,
                    borderTop: s.borderTopColor,
                    bg: s.backgroundColor,
                    iconColor: getComputedStyle(icon).color,
                    nameColor: getComputedStyle(name).color,
                    counterColor: getComputedStyle(counter).color,
                    width: r.width,
                    height: r.height,
                };
            }));
            for (const info of estadosInfo) {
                expect(info.height, `altura estado ${info.id} ${width}px`).toBeGreaterThanOrEqual(44);
                expect(info.color, `borde = tinta ${info.id} ${width}px`).toBe(info.borderTop);
                expect(info.iconColor).toBe(info.color);
                expect(info.nameColor).toBe(info.color);
                expect(info.counterColor).toBe(info.color);
                expect(info.bg).toBe(oscuro ? 'rgb(25, 28, 32)' : 'rgb(255, 255, 255)');
            }
            const todas = estadosInfo[0];
            const cuatro = estadosInfo.slice(1);
            if (width > 320) {
                expect(todas.width).toBeGreaterThan(cuatro[0].width);
            } else {
                expect(todas.width).toBe(cuatro[0].width);
            }

            // Sin estrellas decorativas
            await expect(page.locator('.indice-mast .pi-star, .indice-mast .pi-sparkles')).toHaveCount(0);

            // Cortes responsive: tabla >=991, lista R6 769..990, Fichas R7 <=768
            if (width >= 991) {
                await expect(page.locator('.vista-desktop')).toBeVisible();
                await expect(page.locator('.vista-mobile')).toBeHidden();
                const cols = await page.locator('.vista-desktop thead th').evaluateAll(ths => ths.map(th => {
                    const r = th.getBoundingClientRect();
                    const s = getComputedStyle(th);
                    return { clase: th.className.split(' ')[0], width: Math.round(r.width), pad: s.paddingInlineStart };
                }));
                expect(cols.map(c => c.pad)).toEqual(['2px', '4px', '8px', '8px', '6px', '8px', '8px', '4px']);
                expect(cols[0].width).toBe(48);
                expect(cols[2].width).toBe(96);
                expect(cols[4].width).toBe(90);
                expect(cols[5].width).toBe(142);
                expect(cols[6].width).toBeGreaterThanOrEqual(169);
                expect(cols[6].width).toBeLessThanOrEqual(180);
                expect(cols[7].width).toBe(width <= 1320 ? 124 : 152);
                const bordeTabla = await page.locator('.vista-desktop').evaluate(el => getComputedStyle(el).borderTopColor);
                expect(bordeTabla).toBe(oscuro ? 'rgb(105, 117, 129)' : 'rgb(0, 0, 0)');
            } else {
                await expect(page.locator('.vista-desktop')).toBeHidden();
                await expect(page.locator('.vista-mobile')).toBeVisible();
                const cards = await page.locator('.vista-mobile .card-oferta').evaluateAll(els => els.slice(0, 2).map(el => {
                    const r = el.getBoundingClientRect();
                    return { x: r.x, y: r.y, width: r.width, height: r.height };
                }));
                if (width === 768) {
                    expect(Math.abs(cards[0].y - cards[1].y)).toBeLessThanOrEqual(1);
                    expect(Math.abs(cards[0].width - cards[1].width)).toBeLessThanOrEqual(1);
                } else {
                    expect(cards[1].y).toBeGreaterThan(cards[0].y + 10);
                }
                if (width <= 359) {
                    const matchPos = await page.locator('.vista-mobile .card-oferta').first().evaluate(card => {
                        const titulo = card.querySelector('.card-oferta__titulo')!.getBoundingClientRect();
                        const match = card.querySelector('.card-oferta__match')!.getBoundingClientRect();
                        return { matchBelow: match.top >= titulo.bottom - 1 };
                    });
                    expect(matchPos.matchBelow).toBe(true);
                }
            }

            if (dirCapturas) {
                const tema = oscuro ? 'oscuro' : 'claro';
                await page.screenshot({ path: `${dirCapturas}/vista-${width}-${tema}.png`, animations: 'disabled' });
            }

            if (width === 390 || width === 320) {
                const ficha = await page.locator('.vista-mobile .card-oferta').first().evaluate(card => {
                    const topObjetivo = Math.max(0, Math.round(card.getBoundingClientRect().top + window.scrollY - 76));
                    window.scrollTo({ top: topObjetivo, behavior: 'instant' });
                    const r = card.getBoundingClientRect();
                    const titulo = card.querySelector('.card-oferta__titulo')?.getBoundingClientRect();
                    const match = card.querySelector('.card-oferta__match')?.getBoundingClientRect();
                    const banda = card.querySelector('.card-oferta__footer')?.getBoundingClientRect();
                    const ver = card.querySelector('.btn-ver')?.getBoundingClientRect();
                    return {
                        cardTop: r.top,
                        cardBottom: r.bottom,
                        tituloVisible: Boolean(titulo && titulo.top >= 0 && titulo.bottom <= 900),
                        matchVisible: Boolean(match && match.top >= 0 && match.bottom <= 900),
                        bandaVisible: Boolean(banda && banda.top >= 0 && banda.bottom <= 900),
                        verVisible: Boolean(ver && ver.top >= 0 && ver.bottom <= 900),
                    };
                });
                expect(ficha.cardTop, `ficha top ${width}px`).toBeGreaterThanOrEqual(60);
                expect(ficha.cardBottom, `ficha bottom ${width}px`).toBeLessThanOrEqual(900);
                expect(ficha.tituloVisible).toBe(true);
                expect(ficha.matchVisible).toBe(true);
                expect(ficha.bandaVisible).toBe(true);
                expect(ficha.verVisible).toBe(true);
                if (dirCapturas) {
                    const tema = oscuro ? 'oscuro' : 'claro';
                    await page.screenshot({ path: `${dirCapturas}/ficha-${width}-${tema}.png`, animations: 'disabled' });
                }
                await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
            }
        }
    }
});

test('#213: hover en estados no pinta ni mueve y preserva activo; foco visible por teclado', async ({ page }) => {
    await page.goto('/?mesa=1&tabla=1&contrato213=1');
    await esperarSincronizadoMesa(page);
    const aprobadas = page.locator('.indice-states button[data-indice-filter="aprobada"]');
    const antes = await aprobadas.evaluate(el => ({
        bg: getComputedStyle(el).backgroundColor,
        border: getComputedStyle(el).borderTopColor,
        shadow: getComputedStyle(el).boxShadow,
        rect: el.getBoundingClientRect().toJSON(),
    }));
    await aprobadas.hover();
    const enHover = await aprobadas.evaluate(el => ({
        bg: getComputedStyle(el).backgroundColor,
        border: getComputedStyle(el).borderTopColor,
        shadow: getComputedStyle(el).boxShadow,
        rect: el.getBoundingClientRect().toJSON(),
    }));
    expect(enHover).toEqual(antes);
    await aprobadas.click();
    await expect(aprobadas).toHaveAttribute('aria-pressed', 'true');
    const activo = await aprobadas.evaluate(el => getComputedStyle(el).boxShadow);
    await aprobadas.hover();
    expect(await aprobadas.evaluate(el => getComputedStyle(el).boxShadow)).toBe(activo);

    const rechazadas = page.locator('.indice-states button[data-indice-filter="rechazada"]');
    for (const oscuro of [false, true]) {
        await fijarTema(page, oscuro);
        await expect(aprobadas).toHaveAttribute('aria-pressed', 'true');
        await aprobadas.focus();
        await page.keyboard.press('Tab');
        await expect(rechazadas).toBeFocused();
        const foco = await rechazadas.evaluate(el => {
            const s = getComputedStyle(el);
            return {
                focusVisible: el.matches(':focus-visible'),
                outlineWidth: s.outlineWidth,
                outlineStyle: s.outlineStyle,
                outlineOffset: s.outlineOffset,
                outlineColor: s.outlineColor,
            };
        });
        expect(foco.focusVisible).toBe(true);
        expect(foco.outlineWidth).toBe('2px');
        expect(foco.outlineStyle).toBe('solid');
        expect(foco.outlineOffset).toBe('2px');
        expect(foco.outlineColor).toBe(oscuro ? 'rgb(152, 189, 255)' : 'rgb(22, 73, 181)');
        if (dirCapturas) {
            await page.screenshot({
                path: `${dirCapturas}/foco-estado-1440-${oscuro ? 'oscuro' : 'claro'}.png`,
                animations: 'disabled',
            });
        }
    }
});

test('#213: contrato #180 5/2/1/1/2, ámbito ampliado 6/5/2, selección #209 y Nueva revisión', async ({ page }) => {
    await page.goto('/?mesa=1&tabla=1&contrato213=1');
    await esperarSincronizadoMesa(page);
    const contadores = page.locator('.indice-states .indice-counter');
    await expect(contadores).toHaveText(['5', '2', '1', '1', '2']);
    const leerPosts = () => page.evaluate(() =>
        (window as unknown as { __posts213?: Array<{ metodo: string; ruta: string; cuerpo: unknown }> }).__posts213 ?? []
    );

    const row = (id: number) => page.locator(`.vista-desktop tr[data-oferta-id="${id}"] .checkbox-tabla`);
    await row(901).check();
    await row(904).check();
    await page.getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Confirmar reevaluación', exact: true });
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('901');
    await expect(modal).toContainText('904');

    // Cambiar filtro invalida confirmación obsoleta y conserva IDs elegibles
    await page.locator('[data-indice-filter="aprobada"]').evaluate((el: HTMLElement) => el.click());
    await expect(modal).toBeHidden();
    await expect(row(901)).toBeChecked();
    await expect(page.locator('.indice-selection-notice')).toContainText('Se excluyó 1 oferta');

    // Con selección activa, el botón de la barra unificada dice «Nueva revisión»
    const nuevaRevision = page.locator('.mesa-seleccion .mesa-reevaluar');
    await expect(nuevaRevision).toHaveText('Nueva revisión');
    await nuevaRevision.click();
    await expect(page.getByRole('region', { name: 'Selección para reevaluación', exact: true })).toBeVisible();
    await expect(page.locator('.mesa-seleccion')).toHaveCount(0);
    expect(await leerPosts()).toEqual([]);

    // Fixture ampliado: LinkedIn + Ofertas + QA => Total general 6 / Todas 5 / Resultados 2
    await page.goto('/?mesa=1&tabla=1&contrato213=1&fixtureAmbito=1');
    await esperarSincronizadoMesa(page);
    await page.locator('.mesa-plataforma p-select').click();
    await page.getByRole('option', { name: 'LinkedIn', exact: true }).click();
    await page.locator('.mesa-busqueda input').fill('QA');
    await expect(page.locator('.mesa-resultados')).toContainText('2 resultados');
    await expect(page.locator('.mesa-ambitos .dashboard-stat__valor')).toHaveText('6');
    await expect(page.locator('[data-indice-filter="all"] .indice-counter')).toHaveText('5');
    expect(await leerPosts()).toEqual([]);
});

test('#213: tres operaciones multifuente con cero POST antes de confirmar y rutas correctas', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto('/?mesa=1&tabla=1&contrato213=1');
    await esperarSincronizadoMesa(page);
    const leerPosts = () => page.evaluate(() =>
        (window as unknown as { __posts213?: Array<{ metodo: string; ruta: string; cuerpo: unknown }> }).__posts213 ?? []
    );

    // Abrir «Extraer ofertas» — 0/1/2/todas/0, cancelar: cero POST
    await page.locator('[data-indice-act="extraer"]').click();
    const dlg = page.getByRole('dialog', { name: 'Extraer ofertas', exact: true });
    await expect(dlg).toBeVisible();
    await verificarMarcoDialogoIndice(dlg, false);
    const confirm = dlg.getByRole('button', { name: 'Confirmar extracción', exact: true });
    await expect(confirm).toBeDisabled();
    await expect(dlg.locator('input[value="jooble"]')).toBeDisabled();
    await dlg.locator('input[value="computrabajo"]').check();
    await expect(dlg.locator('.indice-selected-count')).toHaveText('1 fuente seleccionada');
    await expect(confirm).toBeEnabled();
    await dlg.locator('input[value="linkedin"]').check();
    await expect(dlg.locator('.indice-selected-count')).toHaveText('2 fuentes seleccionadas');
    await dlg.getByRole('button', { name: 'Seleccionar todas', exact: true }).click();
    await expect(dlg.locator('.indice-selected-count')).toHaveText('4 fuentes seleccionadas');
    if (dirCapturas) {
        await page.screenshot({ path: `${dirCapturas}/dialogo-extraer-1440-claro.png`, animations: 'disabled' });
    }
    await dlg.getByRole('button', { name: 'Quitar selección', exact: true }).click();
    await expect(confirm).toBeDisabled();
    await dlg.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(dlg).toBeHidden();
    await expect(page.locator('[data-indice-act="extraer"]')).toBeFocused();

    // Captura de «Extraer ofertas» en tema oscuro
    await fijarTema(page, true);
    await page.locator('[data-indice-act="extraer"]').click();
    await expect(dlg).toBeVisible();
    await verificarMarcoDialogoIndice(dlg, true);
    await dlg.getByRole('button', { name: 'Seleccionar todas', exact: true }).click();
    if (dirCapturas) {
        await page.screenshot({ path: `${dirCapturas}/dialogo-extraer-1440-oscuro.png`, animations: 'disabled' });
    }
    await dlg.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(dlg).toBeHidden();
    await fijarTema(page, false);

    // «Evaluar pendientes» sin selector de fuentes, cancelar: cero POST
    await page.locator('[data-indice-act="evaluar"]').click();
    const dlgEval = page.getByRole('dialog', { name: 'Evaluar pendientes', exact: true });
    await expect(dlgEval).toBeVisible();
    await verificarMarcoDialogoIndice(dlgEval, false);
    await expect(dlgEval.locator('input[type="checkbox"]')).toHaveCount(0);
    await dlgEval.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(dlgEval).toBeHidden();

    // «Realizar ciclo completo» con multifuente, cancelar: cero POST
    await page.locator('[data-indice-act="ciclo"]').click();
    const dlgCiclo = page.getByRole('dialog', { name: 'Realizar ciclo completo', exact: true });
    await expect(dlgCiclo).toBeVisible();
    await verificarMarcoDialogoIndice(dlgCiclo, false);
    await expect(dlgCiclo.getByRole('button', { name: 'Confirmar ciclo completo', exact: true })).toBeDisabled();
    await dlgCiclo.locator('input[value="computrabajo"]').check();
    await expect(dlgCiclo.getByRole('button', { name: 'Confirmar ciclo completo', exact: true })).toBeEnabled();
    await dlgCiclo.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(dlgCiclo).toBeHidden();

    // «Más operaciones» ya no duplica Tanda Computrabajo ni Ejecutar todo
    await page.getByRole('button', { name: 'Más operaciones', exact: true }).click();
    const dlgMas = page.getByRole('dialog', { name: 'Más operaciones', exact: true });
    await expect(dlgMas).toBeVisible();
    await expect(dlgMas.getByRole('button', { name: /Tanda Computrabajo/i })).toHaveCount(0);
    await expect(dlgMas.getByRole('button', { name: /Ejecutar todo/i })).toHaveCount(0);
    await dlgMas.getByRole('switch').waitFor();
    await page.keyboard.press('Escape');
    await expect(dlgMas).toBeHidden();
    expect(await leerPosts()).toEqual([]);

    // Confirmar extracción individual (solo Computrabajo) -> POST /scraping/computrabajo
    await page.locator('[data-indice-act="extraer"]').click();
    await dlg.locator('input[value="computrabajo"]').check();
    await confirm.click();
    await expect.poll(leerPosts).toEqual([{ metodo: 'POST', ruta: '/scraping/computrabajo', cuerpo: {} }]);

    // Confirmar extracción múltiple (Computrabajo + LinkedIn) -> POST /automatizacion/ejecutar con incluirEvaluacion: false
    await page.evaluate(() => { (window as unknown as { __posts213?: unknown[] }).__posts213 = []; });
    await page.locator('[data-indice-act="extraer"]').click();
    await dlg.locator('input[value="computrabajo"]').check();
    await dlg.locator('input[value="linkedin"]').check();
    await confirm.click();
    await expect.poll(leerPosts).toEqual([
        { metodo: 'POST', ruta: '/automatizacion/ejecutar', cuerpo: { fuentes: ['computrabajo', 'linkedin'], incluirEvaluacion: false } },
    ]);

    // En ?contrato213=1 solo existen pendientes con fallo_tecnico y aviso_insuficiente -> 0 elegibles para evaluación global
    await page.evaluate(() => { (window as unknown as { __posts213?: unknown[] }).__posts213 = []; });
    await page.locator('[data-indice-act="evaluar"]').click();
    await expect(dlgEval).toBeVisible();
    await verificarMarcoDialogoIndice(dlgEval, false);
    await expect(dlgEval.locator('input[type="checkbox"]')).toHaveCount(0);
    await expect(dlgEval).toContainText('No hay pendientes elegibles en la ventana operativa.');
    await expect(dlgEval.getByRole('button', { name: 'Confirmar evaluación', exact: true })).toHaveCount(0);
    if (dirCapturas) {
        await page.screenshot({ path: `${dirCapturas}/dialogo-evaluar-vacio-1440-claro.png`, animations: 'disabled' });
    }
    await dlgEval.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(dlgEval).toBeHidden();

    // Captura de «Evaluar pendientes» vacío en tema oscuro
    await fijarTema(page, true);
    await page.locator('[data-indice-act="evaluar"]').click();
    await expect(dlgEval).toBeVisible();
    await verificarMarcoDialogoIndice(dlgEval, true);
    if (dirCapturas) {
        await page.screenshot({ path: `${dirCapturas}/dialogo-evaluar-vacio-1440-oscuro.png`, animations: 'disabled' });
    }
    await dlgEval.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(dlgEval).toBeHidden();
    await fijarTema(page, false);
    expect(await leerPosts()).toEqual([]);

    // Captura de «Realizar ciclo completo» en tema oscuro
    await fijarTema(page, true);
    await page.locator('[data-indice-act="ciclo"]').click();
    await expect(dlgCiclo).toBeVisible();
    await verificarMarcoDialogoIndice(dlgCiclo, true);
    await dlgCiclo.locator('input[value="computrabajo"]').check();
    if (dirCapturas) {
        await page.screenshot({ path: `${dirCapturas}/dialogo-ciclo-1440-oscuro.png`, animations: 'disabled' });
    }
    await dlgCiclo.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(dlgCiclo).toBeHidden();
    await fijarTema(page, false);
    expect(await leerPosts()).toEqual([]);

    // Confirmar ciclo completo (solo Computrabajo) -> POST /automatizacion/ejecutar sin incluirEvaluacion: false
    await page.evaluate(() => { (window as unknown as { __posts213?: unknown[] }).__posts213 = []; });
    await page.locator('[data-indice-act="ciclo"]').click();
    await expect(dlgCiclo).toBeVisible();
    await verificarMarcoDialogoIndice(dlgCiclo, false);
    await dlgCiclo.locator('input[value="computrabajo"]').check();
    if (dirCapturas) {
        await page.screenshot({ path: `${dirCapturas}/dialogo-ciclo-1440-claro.png`, animations: 'disabled' });
    }
    await dlgCiclo.getByRole('button', { name: 'Confirmar ciclo completo', exact: true }).click();
    await expect.poll(leerPosts).toEqual([
        { metodo: 'POST', ruta: '/automatizacion/ejecutar', cuerpo: { fuentes: ['computrabajo'] } },
    ]);

    // En ?fuentes213=1 sí hay pendiente elegible -> confirmar evaluación despacha POST /evaluacion/ejecutar
    await page.goto('/?mesa=1&tabla=1&fuentes213=1');
    await esperarSincronizadoMesa(page);
    await page.evaluate(() => { (window as unknown as { __posts213?: unknown[] }).__posts213 = []; });
    await fijarTema(page, true);
    await page.locator('[data-indice-act="evaluar"]').click();
    await expect(dlgEval).toBeVisible();
    await verificarMarcoDialogoIndice(dlgEval, true);
    if (dirCapturas) {
        await page.screenshot({ path: `${dirCapturas}/dialogo-evaluar-1440-oscuro.png`, animations: 'disabled' });
    }
    await dlgEval.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(dlgEval).toBeHidden();
    await fijarTema(page, false);

    await page.locator('[data-indice-act="evaluar"]').click();
    await expect(dlgEval).toBeVisible();
    await verificarMarcoDialogoIndice(dlgEval, false);
    await expect(dlgEval.locator('input[type="checkbox"]')).toHaveCount(0);
    if (dirCapturas) {
        await page.screenshot({ path: `${dirCapturas}/dialogo-evaluar-1440-claro.png`, animations: 'disabled' });
    }
    await dlgEval.getByRole('button', { name: 'Confirmar evaluación', exact: true }).click();
    await expect.poll(leerPosts).toEqual([
        { metodo: 'POST', ruta: '/evaluacion/ejecutar', cuerpo: {} },
    ]);
});

test('#213: navegación por teclado con Escape y texto largo sin desborde ni recorte', async ({ page }) => {
    await page.goto('/?mesa=1&tabla=1&fuentes213=1');
    await esperarSincronizadoMesa(page);
    const btnExtraer = page.locator('[data-indice-act="extraer"]');
    await btnExtraer.focus();
    await expect(btnExtraer).toBeFocused();
    await page.keyboard.press('Enter');
    const dlg = page.getByRole('dialog', { name: 'Extraer ofertas', exact: true });
    await expect(dlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dlg).toBeHidden();
    await expect(btnExtraer).toBeFocused();

    // Título largo en vista compacta 320px no produce desborde horizontal
    await page.setViewportSize({ width: 320, height: 900 });
    await page.evaluate(() => {
        const titulo = document.querySelector('.vista-mobile .card-oferta__titulo');
        if (titulo) titulo.textContent = 'DesarrolladorFullStackAngularNodePostgreSQLSinEspaciosLarguisimoParaPruebaResponsive2026';
    });
    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(desborde).toBeLessThanOrEqual(0);
    const recorteBotones = await page.locator('.indice-states button, .indice-op button').evaluateAll(btns =>
        btns.some(btn => btn.getBoundingClientRect().right > window.innerWidth + 1)
    );
    expect(recorteBotones).toBe(false);
});

test('#213: selección multipágina se conserva al cruzar 768 ↔ 769 y 990 ↔ 991', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    await page.goto('/?mesa=1&tabla=1&fuentes213=1');
    await esperarSincronizadoMesa(page);
    const primera = page.locator('.vista-mobile .card-oferta input[type="checkbox"]').first();
    const idPrimera = await primera.evaluate(el => el.closest('article')!.getAttribute('data-oferta-id'));
    await primera.check();
    await page.getByRole('button', { name: 'Página siguiente', exact: true }).click();
    await page.locator('.vista-mobile .card-oferta input[type="checkbox"]').first().check();
    await expect(page.locator('.mesa-resultados')).toContainText('2 seleccionadas');

    await page.setViewportSize({ width: 769, height: 900 });
    await expect(page.locator('.mesa-resultados')).toContainText('2 seleccionadas');
    await page.setViewportSize({ width: 991, height: 900 });
    await expect(page.locator('.mesa-resultados')).toContainText('2 seleccionadas');
    await page.setViewportSize({ width: 768, height: 900 });
    await page.getByRole('button', { name: 'Página anterior', exact: true }).click();
    await expect(page.locator(`.vista-mobile .card-oferta[data-oferta-id="${idPrimera}"] input[type="checkbox"]`)).toBeChecked();
});
