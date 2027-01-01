import { expect, test } from '@playwright/test';

test.beforeEach(async ({ context }) => {
    await context.route('**/*', ruta => {
        const { origin, pathname } = new URL(ruta.request().url());
        return origin === 'http://127.0.0.1:4350' && !pathname.startsWith('/api') && ruta.request().method() === 'GET'
            ? ruta.continue() : ruta.abort();
    });
});

for (const tema of ['light', 'dark']) {
    test(`Línea: banda, teclado y selección en ${tema}`, async ({ page }) => {
        await page.addInitScript(t => localStorage.setItem('busca-empleos.tema', t), tema);
        await page.goto('/preferencias?mesa=1&rutas=1&visual=1');
        const tabs = page.getByRole('tab');
        await expect(tabs).toHaveText(['PERFIL', 'TECNOLOGÍAS', 'ROLES', 'BÚSQUEDA', 'IA', 'IMPORTAR CV', 'EVALUACIONES']);
        const contenido = page.locator('.contenido-principal');
        for (const width of [1440, 761, 760, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await expect(contenido).toHaveCSS('margin-left', width > 1220 ? '256px' : '0px');
            await expect.poll(() => contenido.evaluate(el => el.getAnimations({ subtree: true })
                .filter(a => a instanceof CSSTransition && a.playState === 'running').length)).toBe(0);
            await page.evaluate(() => document.fonts.ready);
            const filas = await tabs.evaluateAll(elementos => {
                const grupos = new Map<number, number>();
                for (const tab of elementos) {
                    const { y, width, height, left, right } = tab.getBoundingClientRect();
                    if (width < 44 || height < 44 || left < 0 || right > innerWidth) return [];
                    grupos.set(y, (grupos.get(y) ?? 0) + 1);
                }
                return [...grupos.values()];
            });
            expect(filas, `${width}px`).toEqual(width <= 760 ? [3, 2, 2] : [7]);
        }
        await tabs.first().press('ArrowRight');
        await page.keyboard.press('Enter');
        await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(tabs.nth(1)).toHaveCSS('box-shadow', /inset/);
        await tabs.nth(1).press('ArrowLeft');
        await expect(tabs.first()).toBeFocused();
        await page.getByRole('tab', { name: 'IA', exact: true }).click();
        const modelo = page.getByRole('combobox', { name: 'Modelo evaluación ofertas' });
        await modelo.press('Space');
        const seleccion = page.getByRole('option', { selected: true });
        const tinta = 'rgb(19, 19, 19)';
        const papel = 'rgb(255, 255, 255)';
        await expect(seleccion).toHaveCSS('background-color', tema === 'dark' ? papel : tinta);
        await expect(seleccion).toHaveCSS('color', tema === 'dark' ? tinta : papel);
        await page.keyboard.press('Escape');
        await expect(modelo).toBeFocused();
    });

    test(`Roles: Prioridad enfoca el selector de su fila a 320 px en ${tema}`, async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 900 });
        await page.addInitScript(t => localStorage.setItem('busca-empleos.tema', t), tema);
        await page.goto('/preferencias');
        await page.getByRole('tab', { name: 'ROLES' }).click();
        const filas = page.locator('.roles-grid__fila');
        await expect(filas).toHaveCount(3);
        const verificarPrioridad = async (indice: number) => {
            const fila = filas.nth(indice);
            const nombre = fila.getByRole('textbox').first();
            const prioridad = fila.getByRole('combobox');
            const rotulo = fila.getByText('Prioridad', { exact: true });
            const rol = await nombre.inputValue() || `rol ${indice + 1}`;
            await expect(prioridad).toHaveAccessibleName(`Prioridad de ${rol}`);
            await nombre.focus();
            await rotulo.click();
            await expect(prioridad).toBeFocused();
            expect((await prioridad.getAttribute('aria-labelledby'))?.split(' ')).toContain(await rotulo.getAttribute('id'));
            await expect(prioridad).toHaveAttribute('aria-expanded', 'false');
            await page.keyboard.press('Space');
            await expect(prioridad).toHaveAttribute('aria-expanded', 'true');
            await page.keyboard.press('Escape');
            await expect(prioridad).toBeFocused();
            await page.keyboard.press('Shift+Tab');
            await expect(nombre).toBeFocused();
            await page.keyboard.press('Tab');
            await expect(prioridad).toBeFocused();
            await page.keyboard.press('Tab');
            await expect(fila.getByRole('textbox').last()).toBeFocused();
        };
        for (let i = 0; i < 3; i++) await verificarPrioridad(i);
        await filas.last().getByRole('textbox').first().fill('');
        await verificarPrioridad(2);
        await filas.first().getByRole('button', { name: /^Quitar / }).click();
        await expect(filas).toHaveCount(2);
        await verificarPrioridad(0);
        await verificarPrioridad(1);
    });

    test(`Reevaluación: el enlace tras guardar tiene al menos 44 px de alto en ${tema}`, async ({ page }) => {
        await page.addInitScript(t => localStorage.setItem('busca-empleos.tema', t), tema);
        await page.goto('/preferencias?mesa=1&rutas=1&visual=1');
        await page.getByRole('tab', { name: 'ROLES' }).click();
        await page.getByRole('textbox', { name: 'Nombre del rol 1', exact: true }).fill('QA de interfaces');
        await page.getByRole('button', { name: 'Guardar preferencias', exact: true }).click();
        const enlace = page.getByRole('link', { name: 'Seleccionar ofertas para volver a evaluar' });
        await expect(enlace).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        expect(await enlace.evaluate(a => a.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
        await expect(enlace).toHaveCSS('align-items', 'center');
        const cerrar = page.locator('.p-toast-close-button');
        await expect(cerrar).toBeVisible();
        expect(await cerrar.evaluate(boton => {
            const contenedor = boton.parentElement!;
            const caja = contenedor.getBoundingClientRect();
            const accion = boton.getBoundingClientRect();
            return accion.width >= 44 && accion.height >= 44 && contenedor.scrollWidth <= contenedor.clientWidth
                && accion.left >= caja.left && accion.right <= caja.right
                && accion.top >= caja.top && accion.bottom <= caja.bottom;
        })).toBe(true);
        await cerrar.click();
        await expect(cerrar).toBeHidden();
    });

    test(`Búsqueda: sugerencia larga y borrado de chips a 320 px en ${tema}`, async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 900 });
        await page.addInitScript(t => localStorage.setItem('busca-empleos.tema', t), tema);
        await page.goto('/preferencias?mesa=1&rutas=1&visual=1');
        await page.getByRole('tab', { name: 'BÚSQUEDA' }).click();
        const campo = page.getByLabel('Términos de búsqueda', { exact: true });
        const termino = 'AnalistaDeCalidadDeAplicacionesEmpresarialesConPruebasDeAccesibilidad';
        const opcion = page.locator('.p-autocomplete-overlay').getByRole('option', { name: termino, exact: true });
        await campo.fill(termino);
        await expect(opcion).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        expect.soft(await opcion.evaluate(el => {
            const caja = el.getBoundingClientRect();
            return caja.left >= 0 && caja.right <= innerWidth && el.scrollWidth <= el.clientWidth
                && document.documentElement.scrollWidth <= innerWidth;
        })).toBe(true);
        await campo.press('ArrowDown');
        await campo.press('Enter');
        await expect(campo).toBeFocused();
        const chip = page.locator('.p-chip').filter({ hasText: termino });
        const quitar = chip.locator('.p-chip-remove-icon');
        await expect(quitar).toBeVisible();
        expect.soft(await quitar.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
        await quitar.click({ position: { x: 8, y: 4 } });
        await expect(chip).toHaveCount(0);
        await campo.fill(termino);
        await opcion.click();
        await expect(chip).toBeVisible();
        await campo.press('Backspace');
        await expect(chip).toHaveCount(0);
    });

    test(`Tecnologías: valores completos al reaparecer el lateral en ${tema}`, async ({ page }) => {
        await page.addInitScript(t => localStorage.setItem('busca-empleos.tema', t), tema);
        await page.goto('/preferencias?mesa=1&rutas=1&visual=1');
        await page.getByRole('tab', { name: 'TECNOLOGÍAS' }).click();
        const tabla = page.locator('.tabla-tech--amplia');
        for (const [campo, opcion] of [['Nivel', 'Avanzado'], ['Importancia', 'No prioritaria']]) {
            await tabla.getByRole('combobox', { name: `${campo} de Angular` }).click();
            await page.getByRole('option', { name: opcion, exact: true }).click();
        }
        const valores = tabla.getByRole('combobox');
        await expect(valores).toHaveCount(18);
        for (const width of [1220, 1221, 1440, 1024, 768, 390, 356, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await expect(page.locator('.contenido-principal')).toHaveCSS('margin-left', width > 1220 ? '256px' : '0px');
            await page.evaluate(() => document.fonts.ready);
            const recortes = await valores.evaluateAll(campos => campos.filter(campo => {
                const rango = document.createRange();
                rango.selectNodeContents(campo);
                const caja = campo.getBoundingClientRect();
                const flecha = campo.closest('p-select')!.querySelector('.p-select-dropdown')!.getBoundingClientRect();
                return !rango.getClientRects().length || [...rango.getClientRects()].some(r =>
                    r.left < caja.left || r.right > Math.min(caja.right, flecha.left) || r.top < caja.top || r.bottom > caja.bottom);
            }).map(campo => campo.textContent));
            expect.soft(recortes, `${width}px`).toEqual([]);
        }
    });
}

test('Roles: rótulos vinculados y acción dentro de cada fila móvil', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto('/preferencias');
    await page.getByRole('tab', { name: 'ROLES' }).click();
    const filas = page.locator('.roles-grid__fila');
    await expect(filas).toHaveCount(3);
    for (const fila of await filas.all()) {
        await expect(fila.locator('label:visible')).toHaveText(['Rol', 'Prioridad', 'Aliases']);
        expect(await fila.locator('label').evaluateAll(labels => labels.every(l =>
            l.htmlFor && l.parentElement!.contains(document.getElementById(l.htmlFor))))).toBe(true);
        const quitar = fila.getByRole('button', { name: /^Quitar / });
        expect(await quitar.evaluate(b => b.getBoundingClientRect().right <= b.closest('.roles-grid')!.getBoundingClientRect().right)).toBe(true);
    }
    await filas.first().getByRole('button', { name: /^Quitar Desarrollo frontend/ }).click();
    await expect(filas.first().getByRole('textbox').first()).toHaveValue(/^QA manual/);
});

test('Importar CV: caben las respuestas, notas y acciones de los dos tipos de preguntas a 320 px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto('/preferencias');
    await page.getByRole('tab', { name: 'IMPORTAR CV' }).click();
    await page.getByLabel('Borrador temporal: corregir o pegar texto del CV').fill('# Texto sintético');
    await page.getByRole('button', { name: 'Analizar este texto con IA' }).click();
    for (const tipo of ['accionable', 'informativa']) {
        const pregunta = page.locator(`.importar-pregunta--${tipo}`).first();
        await pregunta.getByRole('textbox').fill('Respuesta'.repeat(20));
        await pregunta.getByRole('button', { name: 'Guardar nota e ignorar' }).click();
        await expect(pregunta).toContainText('Estado: nota');
        expect.soft(await pregunta.evaluate(p => {
            const caja = p.getBoundingClientRect();
            return [...p.querySelectorAll('textarea, button, small, .importar-acciones')].every(el => {
                const r = el.getBoundingClientRect();
                return r.left >= caja.left && r.right <= caja.right && el.scrollWidth <= el.clientWidth;
            });
        }), tipo).toBe(true);
    }
});
