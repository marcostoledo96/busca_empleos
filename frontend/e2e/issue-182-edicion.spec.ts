import { expect, test } from '@playwright/test';
import { abrirLateralMesa } from './mesa-interacciones';

test.beforeEach(async ({ context }) => {
    await context.route('**/*', ruta => {
        const { origin, pathname } = new URL(ruta.request().url());
        return origin === 'http://127.0.0.1:4350' && !pathname.startsWith('/api') && ruta.request().method() === 'GET'
            ? ruta.continue() : ruta.abort();
    });
});

test('la entrada directa a Preferencias no enfoca un campo fuera de pantalla', async ({ page }) => {
    await page.goto('/preferencias?mesa=1&rutas=1&visual=1');
    await expect(page.getByRole('tab', { name: 'PERFIL', exact: true })).toBeVisible();
    const ausentes = page.getByRole('combobox', { name: /Conocimientos.*NO manejás/i });
    await expect(ausentes).toBeVisible();
    expect(await ausentes.getAttribute('autofocus')).toBeNull();
    expect(await page.evaluate(() => ({ scroll: scrollY, foco: document.activeElement?.tagName }))).toEqual({ scroll: 0, foco: 'BODY' });
});

for (const tema of ['light', 'dark']) {
    test(`Tecnologías: Secundaria se lee completa con reflujo y teclado en ${tema}`, async ({ page }) => {
        await page.addInitScript(t => localStorage.setItem('busca-empleos.tema', t), tema);
        await page.goto('/preferencias?mesa=1&rutas=1&visual=1');
        await page.getByRole('tab', { name: 'TECNOLOGÍAS', exact: true }).click();
        await expect(page.locator('html')).toHaveClass(tema === 'dark' ? 'dark' : '');
        const tabla = page.locator('.tabla-tech--amplia');
        const importancia = tabla.getByRole('combobox', { name: 'Importancia de Node.js', exact: true });
        const largas = tabla.getByRole('combobox', { name: /^Importancia de PruebasDeAccesibilidad/ });
        await expect(importancia).toHaveText('Secundaria');
        await expect(largas).toHaveText('Secundaria');
        for (const escala of [100, 200]) {
            await page.evaluate(valor => document.documentElement.style.fontSize = valor + '%', escala);
            for (const ancho of [1440, 1221, 1024, 961, 768, 390, 356, 320]) {
                await page.setViewportSize({ width: ancho, height: 900 });
                await expect(page.locator('.contenido-principal')).toHaveCSS('margin-left', ancho > 1220 ? '256px' : '0px');
                await page.evaluate(() => document.fonts.ready.then(() => undefined));
                // El selector puede recortar el valor aun sin desborde de la tabla.
                for (const campo of [importancia, largas]) {
                    await expect(campo).toHaveCSS('font-size', escala === 100 ? '14px' : '28px');
                    expect.soft(await campo.evaluate(el => {
                        const texto = document.createRange();
                        texto.selectNodeContents(el);
                        const caja = el.getBoundingClientRect();
                        const flecha = el.closest('p-select')!.querySelector('.p-select-dropdown')!.getBoundingClientRect();
                        const lineas = [...texto.getClientRects()];
                        return lineas.length > 0 && lineas.every(r => r.left >= caja.left && r.right <= caja.right
                            && r.top >= caja.top && r.bottom <= caja.bottom && r.right <= flecha.left);
                    }), `Secundaria a ${ancho}px, texto ${escala}%`).toBe(true);
                }
                expect.soft(await tabla.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
            }
        }
        await tabla.getByRole('combobox', { name: 'Categoría de Node.js', exact: true }).focus();
        await page.keyboard.press('Tab');
        await expect(importancia).toBeFocused();
        await page.keyboard.press('Space');
        await expect(importancia).toHaveAttribute('aria-expanded', 'true');
        await page.keyboard.press('Escape');
        await expect(importancia).toBeFocused();
        await expect(importancia).toHaveText('Secundaria');
    });
}

for (const anchos of [[1440, 1024, 961], [960, 768, 601], [600, 390, 356], [355, 320]]) {
    test(`Tecnologías ajusta sus campos y la acción a ${anchos.join('/')} px`, async ({ page }) => {
        await page.goto('/preferencias');
        await page.getByRole('tab', { name: 'TECNOLOGÍAS', exact: true }).click();
        const matriz = page.locator('.tabla-tech--amplia');
        const primera = matriz.locator('.tabla-tech__fila').first();
        const ultima = matriz.locator('.tabla-tech__fila').last();
        for (const ancho of anchos) {
            await page.setViewportSize({ width: ancho, height: 900 });
            await expect(primera.getByRole('textbox', { name: 'Nombre de tecnología 1' })).toHaveValue('Angular');
            await expect(ultima.getByRole('button', { name: 'Quitar Java', exact: true })).toBeVisible();
            expect(await matriz.evaluate(el => el.scrollWidth - el.clientWidth), `exceso a ${ancho}px`).toBe(0);
            if (ancho <= 960) {
                await expect(primera.locator('label:visible')).toHaveText(['Tecnología', 'Nivel', 'Categoría', 'Importancia', 'Aliases', 'Evidencia']);
            }
        }
        if (anchos.includes(320)) {
            await primera.getByRole('textbox', { name: 'Nombre de tecnología 1' }).focus();
            await page.keyboard.press('Tab');
            await expect(primera.getByRole('combobox', { name: 'Nivel de Angular' })).toBeFocused();
            await ultima.getByRole('combobox', { name: 'Importancia de Java' }).focus();
            await page.keyboard.press('Shift+Tab');
            await expect(ultima.getByRole('combobox', { name: 'Categoría de Java' })).toBeFocused();
        }
    });
}

test('las dos guardias conservan o descartan su propio borrador sin transferirlo', async ({ page }) => {
    await page.goto('/preferencias?mesa=1&rutas=1&visual=1');
    const nombre = page.locator('#nombre');
    const contacto = page.locator('#contacto');
    const seguir = async (enlace: string, aceptar?: boolean) => {
        const lateral = await abrirLateralMesa(page);
        const link = lateral.getByRole('link', { name: new RegExp(`^${enlace}$`, 'i') });
        if (aceptar === undefined) {
            await link.click();
            return null;
        }
        const captura = page.waitForEvent('dialog').then(async dialogo => {
            const texto = dialogo.message();
            if (aceptar) await dialogo.accept();
            else await dialogo.dismiss();
            return texto;
        });
        const [texto] = await Promise.all([captura, link.click()]);
        return texto;
    };
    await nombre.fill('Borrador de Preferencias');
    expect(await seguir('Mi CV', false)).toContain('cambios de preferencias');
    await expect(page).toHaveURL(/\/preferencias/);
    await expect(nombre).toHaveValue('Borrador de Preferencias');
    expect(await seguir('Mi CV', true)).toContain('cambios de preferencias');
    await expect(page).toHaveURL(/\/cv$/);
    await expect(nombre).not.toHaveValue('Borrador de Preferencias');
    await contacto.fill('Borrador imprimible sintético');
    expect(await seguir('Preferencias', false)).toMatch(/borrador/i);
    await expect(page).toHaveURL(/\/cv$/);
    await expect(contacto).toHaveValue('Borrador imprimible sintético');
    expect(await seguir('Preferencias', true)).toMatch(/borrador/i);
    await expect(nombre).toHaveValue('Candidatura sintética');
    await seguir('Mi CV');
    await expect(contacto).not.toHaveValue('Borrador imprimible sintético');
});

for (const [ruta, campo] of [['preferencias', '#nombre'], ['cv', '#contacto']]) {
    test(`protege el borrador de /${ruta} al recargar con interacción previa`, async ({ page }) => {
        await page.goto(`/${ruta}?mesa=1&rutas=1&visual=1`);
        const editor = page.locator(campo);
        const original = await editor.inputValue();
        await editor.click();
        await editor.fill('Cambio sintético sin confirmar');
        const dialogo = page.waitForEvent('dialog').then(async evento => {
            expect(evento.type()).toBe('beforeunload');
            await evento.dismiss();
        });
        await page.evaluate(() => { requestAnimationFrame(() => location.reload()); });
        await dialogo;
        await expect(editor).toHaveValue('Cambio sintético sin confirmar');
        const aceptar = page.waitForEvent('dialog').then(async evento => {
            expect(evento.type()).toBe('beforeunload');
            await evento.accept();
        });
        const carga = page.waitForEvent('load');
        await page.evaluate(() => { requestAnimationFrame(() => location.reload()); });
        await Promise.all([aceptar, carga]);
        await expect(editor).toHaveValue(original);
    });
}

test('imprime desde /cv, sólo el documento revisado y sin controles de pantalla', async ({ page }, info) => {
    await page.goto('/cv?mesa=1&rutas=1&visual=1');
    await page.locator('#contacto').fill('Contacto ficticio de QA');
    await expect(page.locator('#ver-previa')).toBeDisabled();
    const bloque = page.getByRole('group', { name: 'Bloque 1', exact: true });
    await bloque.getByLabel('Título (opcional)').fill('Proyecto sintético de impresión');
    await bloque.getByLabel('Texto del bloque').fill(Array.from({ length: 94 }, (_, i) =>
        `Línea sintética ${i + 1}: ${'IdentificadorSinEspacios'.repeat(7)}`).join('\n'));
    await bloque.getByRole('checkbox', { name: 'Incluir este bloque revisado' }).check();
    await page.locator('#confirmar-revision').check();
    await page.locator('#ver-previa').click();
    await page.emulateMedia({ media: 'print' });
    await expect(page).toHaveURL(/\/cv\?/);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Imprimir/ })).toHaveCount(0);
    const documento = page.getByRole('article', { name: 'Vista previa del CV' });
    await expect(documento.getByRole('heading', { name: 'Proyecto sintético de impresión' })).toBeVisible();
    await expect(documento).not.toContainText('Políticas del sistema');
    await expect(documento).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(documento).toHaveCSS('line-height', '19.8px');
    expect(await documento.evaluate(el => el.scrollWidth)).toBe(await documento.evaluate(el => el.clientWidth));
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.pdf({ path: info.outputPath('cv-a4-sintetico.pdf'), preferCSSPageSize: true });
    await page.emulateMedia({ media: 'screen' });
    await page.locator('#volver-editar').click();
    await page.locator('#contacto').fill('Modificación que invalida la revisión');
    await expect(page.locator('#ver-previa')).toBeDisabled();
});
