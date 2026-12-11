import { expect, test } from '@playwright/test';

const titulo = 'Soporte Técnico Informático JR';
const motivo = 'Confirmar si Active Directory es obligatorio y si contás con esa experiencia.';
const motivoLargo = [
    motivo,
    'El aviso no aclara si el soporte se limita a altas y bajas de usuarios o si también incluye administración de servidores, permisos y políticas de grupo. Antes de postular, conviene consultar qué tareas son obligatorias.',
    'También falta saber si el equipo ofrece formación inicial y con qué frecuencia surgen incidencias de directorio. Ninguna de estas preguntas cambia la afinidad técnica ni confirma todavía el requisito.',
].join('\n\n');
const afinidad = /80\s*%/;

test.beforeEach(async ({ context, page }) => {
    await context.route('**/*', ruta => new URL(ruta.request().url()).origin === 'http://127.0.0.1:4350'
        ? ruta.continue() : ruta.abort());
    await page.clock.setFixedTime(new Date('2026-01-15T18:00:00.000Z'));
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test(`Kubernetes por confirmar y oferta sin evaluar · ${viewport.width}×${viewport.height}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto('/?detalle=calibracion-105-kubernetes');
        const confirmacion = page.getByRole('combobox', { name: 'Filtros secundarios' });
        const pendientes = page.getByRole('button', { name: /^Sin evaluar/i });
        await expect(confirmacion.locator('option[value=por_confirmar]')).toHaveText(/por confirmar.*\b1\b/i);
        await expect(pendientes).toHaveAccessibleName(/sin evaluar.*\b1\b/i);

        const movil = viewport.width < 769;
        const oferta = (tituloOferta: string) => movil
            ? page.getByRole('listitem', { name: `Oferta: ${tituloOferta}`, exact: true })
            : page.getByRole('row').filter({ hasText: tituloOferta });
        const kubernetes = 'Operaciones de plataforma junior';
        const sinDescripcion = 'Oferta sin descripción';
        await expect(oferta(kubernetes)).toBeVisible();
        await expect(oferta(sinDescripcion)).toBeVisible();
        const llamadas = page.getByLabel('Llamadas simuladas');
        const registro = await llamadas.textContent();
        await confirmacion.selectOption('por_confirmar');
        await expect(oferta(sinDescripcion)).toHaveCount(0);
        await expect(oferta(kubernetes)).toContainText('Buena afinidad · Por confirmar');
        await expect(oferta(kubernetes)).toContainText(afinidad);
        await expect(oferta(kubernetes)).not.toContainText('Confirmar si Kubernetes es obligatorio');
        await (movil ? oferta(kubernetes) : oferta(kubernetes).getByRole('button', { name: `Ver detalle de ${kubernetes}` })).click();
        const detalle = page.getByRole('dialog');
        await expect(detalle).toContainText('80 % de afinidad');
        await expect(detalle.locator('.detalle-razon')).toHaveText('Motivo: Confirmar si Kubernetes es obligatorio y si contás con esa experiencia.');
        await detalle.locator('summary', { hasText: 'Ver desglose y evidencias del matching' }).click();
        const duda = detalle.locator('.desglose-por-confirmar');
        await expect(duda.getByText('Kubernetes', { exact: true })).toBeVisible();
        await expect(duda.getByText('El aviso menciona Kubernetes sin indicar si es obligatorio.', { exact: false })).toBeVisible();
        await expect(duda.getByText('Perfil:', { exact: true })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(detalle).toBeHidden();

        await pendientes.click();
        await expect(oferta(kubernetes)).toHaveCount(0);
        await expect(oferta(sinDescripcion)).toContainText('Sin evaluar');
        await expect(oferta(sinDescripcion)).not.toContainText(/por confirmar|afinidad|fallo técnico/i);
        await page.getByRole('button', { name: 'Limpiar filtro', exact: true }).click();
        await expect(oferta(kubernetes)).toBeVisible();
        await expect(oferta(sinDescripcion)).toBeVisible();
        await expect(llamadas).toHaveText(registro ?? '');
        expect(await page.getByLabel('Llamadas simuladas').textContent()).not.toMatch(/(^|\n)(POST|PATCH) /);
    });

    test(`F6: dashboard con resultados mixtos de la API simulada · ${viewport.width}×${viewport.height}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto('/?detalle=calibracion-105-f6');
        const confirmacion = page.getByRole('combobox', { name: 'Filtros secundarios' });
        const rechazadas = page.getByRole('button', { name: /^Rechazadas/i });
        await expect(page.getByRole('status', { name: 'Total general', exact: true })).toHaveText('4');
        await expect(page.getByRole('button', { name: /^Con fallo técnico/i })).toHaveAccessibleName(/con fallo técnico.*\b1\b/i);
        await expect(confirmacion.locator('option[value=por_confirmar]')).toHaveText(/por confirmar.*\b2\b/i);
        await expect(rechazadas).toHaveAccessibleName(/rechazadas.*\b2\b/i);

        const movil = viewport.width < 769;
        const oferta = (nombre: string) => movil
            ? page.getByRole('listitem', { name: `Oferta: ${nombre}`, exact: true })
            : page.getByRole('row').filter({ hasText: nombre });
        const abrir = (nombre: string) => (movil ? oferta(nombre) : oferta(nombre).getByRole('button', { name: `Ver detalle de ${nombre}`, exact: true })).click();
        const detalle = page.getByRole('dialog');
        const detalleEvidencia = detalle.locator('summary', { hasText: 'Ver desglose y evidencias del matching' });
        const confirmables = ['Operaciones de plataforma junior', 'Soporte de clústeres junior'];
        const exclusiones = [['Infraestructura de contenedores junior', 'Kubernetes'], ['Soporte de directorio junior', 'Active Directory']];
        await confirmacion.selectOption('por_confirmar');
        for (const [nombre] of exclusiones) await expect(oferta(nombre)).toHaveCount(0);
        for (const nombre of confirmables) {
            await expect(oferta(nombre)).toContainText('Buena afinidad · Por confirmar');
            await expect(oferta(nombre)).toContainText(afinidad);
            await abrir(nombre);
            await expect(detalle).toContainText('80 % de afinidad');
            await expect(detalle).toContainText('0 exclusiones');
            await detalleEvidencia.click();
            const duda = detalle.locator('.desglose-por-confirmar');
            await expect(duda.getByText('Perfil:', { exact: true })).toHaveCount(0);
            if (nombre === confirmables[1]) await expect(detalle).toContainText('Tiempo de espera agotado en el último intento sintético.');
            await page.keyboard.press('Escape');
            await expect(detalle).toBeHidden();
        }

        await rechazadas.click();
        for (const nombre of confirmables) await expect(oferta(nombre)).toHaveCount(0);
        for (const [nombre, tecnologia] of exclusiones) {
            await abrir(nombre);
            await expect(detalle).toContainText(`Ausencia confirmada de experiencia con ${tecnologia}.`);
            await expect(detalle).toContainText('1 exclusiones');
            await detalleEvidencia.click();
            await expect(detalle.locator('.desglose-en-contra')).toContainText(`Declaré que no tengo experiencia con ${tecnologia}.`);
            await page.keyboard.press('Escape');
            await expect(detalle).toBeHidden();
        }
        expect(await page.getByLabel('Llamadas simuladas').textContent()).not.toMatch(/(^|\n)(POST|PATCH) /);
    });

    for (const tema of ['light', 'dark'] as const) {
        test(`afinidad por confirmar · ${viewport.width}×${viewport.height} · ${tema}`, async ({ page }, info) => {
            await page.setViewportSize(viewport);
            const cargarListado = async (parametros: string) => {
                await page.goto(`/?detalle=calibracion-105${parametros}`);
                // El harness monta el dashboard sin App; aplico la misma clase que toggleTema().
                await page.locator('html').evaluate((raiz, oscuro) => raiz.classList.toggle('dark', oscuro), tema === 'dark');
                if (tema === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/);
                else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
                const filtro = page.getByRole('combobox', { name: 'Filtros secundarios' });
                await expect(filtro.locator('option[value=por_confirmar]')).toHaveText(/por confirmar.*\b1\b/i);
                await filtro.selectOption('por_confirmar');
                await page.evaluate(() => document.fonts.ready);
            };
            const movil = viewport.width < 769;
            const oferta = movil
                ? page.getByRole('listitem', { name: `Oferta: ${titulo}`, exact: true })
                : page.getByRole('row').filter({ hasText: titulo });
            const disparador = movil ? oferta : oferta.getByRole('button', { name: `Ver detalle de ${titulo}`, exact: true });
            const medir = () => oferta.evaluate(elemento => ({
                alto: elemento.getBoundingClientRect().height,
                desborde: document.documentElement.scrollWidth - innerWidth,
                desbordeListado: elemento.scrollWidth - elemento.clientWidth,
            }));
            await cargarListado('');
            await expect(disparador).toBeVisible();
            const corto = await medir();
            const textoListadoCorto = await oferta.textContent();

            await cargarListado(`&motivo=${encodeURIComponent(motivoLargo)}`);
            await expect(disparador).toBeVisible();
            const largo = await medir();
            const textoListadoLargo = await oferta.textContent();
            await expect(oferta).toContainText('Buena afinidad · Por confirmar');
            await expect(oferta).toContainText(afinidad);
            await expect(oferta).not.toContainText(/pendiente de evaluación|aprobada|rechazada/i);
            await page.screenshot({ path: info.outputPath('listado.png') });

            const llamadas = page.getByLabel('Llamadas simuladas');
            const registroAntes = await llamadas.textContent();
            await page.keyboard.press('Tab');
            await disparador.focus();
            await expect(disparador).toBeFocused();
            await expect(disparador).toHaveCSS('outline-style', 'solid');
            await page.keyboard.press('Enter');
            const detalle = page.getByRole('dialog');
            await expect(detalle.getByRole('heading', { name: titulo })).toBeVisible();
            await expect(detalle).toContainText(afinidad);
            const razon = detalle.locator('.detalle-razon');
            await expect(razon).toBeVisible();
            await expect(razon).toHaveText(`Motivo: ${motivoLargo}`);
            expect(await razon.textContent()).toContain(motivoLargo);
            await expect(detalle).not.toContainText('No manejás Active Directory');
            await detalle.locator('summary', { hasText: 'Ver desglose y evidencias del matching' }).click();
            const requisito = detalle.locator('.desglose-por-confirmar');
            await expect(requisito.getByText('Active Directory', { exact: true })).toBeVisible();
            await expect(requisito.getByText('El aviso menciona Active Directory.', { exact: false })).toBeVisible();
            await page.screenshot({ path: info.outputPath('detalle.png') });
            await page.keyboard.press('Escape');
            await expect(detalle).toBeHidden();
            await expect(disparador).toBeFocused();

            await expect(llamadas).toHaveText(registroAntes ?? '');
            expect(registroAntes).not.toMatch(/(^|\n)(POST|PATCH|PUT|DELETE) /);
            expect(largo.desborde).toBeLessThanOrEqual(0);
            expect(largo.desbordeListado).toBeLessThanOrEqual(corto.desbordeListado);
            expect.soft(largo.alto, 'el motivo largo no aumenta el alto del listado').toBeLessThanOrEqual(corto.alto + 1);
            expect(textoListadoCorto).not.toContain(motivo);
            expect(textoListadoLargo).not.toContain(motivo);
        });
    }
}
