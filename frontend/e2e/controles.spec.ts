import { test, expect } from '@playwright/test';

for (const width of [1440, 390]) {
    test(`progreso del lote del ciclo y recarga a ${width}px @ciclo159`, async ({ page, context }) => {
        await context.route('**/*', ruta => new URL(ruta.request().url()).origin === 'http://127.0.0.1:4350'
            ? ruta.continue() : ruta.abort());
        await page.setViewportSize({ width, height: 900 });
        await page.clock.install();
        await page.goto('/?ciclo=activo');
        await page.getByRole('button', { name: 'Ejecutar ciclo completo de scraping y evaluación' }).click();
        const modal = page.getByRole('dialog', { name: 'Ciclo completo en progreso' });
        await expect(modal).toBeVisible();
        await page.clock.fastForward(501);
        await page.clock.fastForward(2000);
        await expect(modal.getByText('LinkedIn', { exact: true })).toBeVisible();
        await expect(modal.getByText('Guardando en BD', { exact: true })).toBeVisible();
        await expect(modal.getByText(/Avance ponderado/)).toBeVisible();
        await page.clock.fastForward(2000);
        await expect(modal.getByText('Preparando evaluación…', { exact: true })).toBeVisible();
        await expect(modal.getByText(/%/)).toBeHidden();
        await page.clock.fastForward(2000);
        const avance = 'Evaluación IA · 8 de 40 ofertas procesadas (20 %)';
        await expect(modal.getByRole('status').getByText(avance, { exact: true })).toBeVisible();
        await expect(modal.getByText('85%')).toBeHidden();
        expect(await modal.locator('.overlay-carga__cuadro').evaluate(el => {
            const rect = el.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= innerWidth;
        })).toBe(true);
        await page.reload();
        await expect(modal.getByText(avance, { exact: true })).toBeVisible();
    });
}

for (const [caso, avisos] of [
    ['cero', ['No hay ofertas pendientes para evaluar.', 'Evaluación finalizada.']],
    ['error', ['Evaluación IA · 8 de 40 ofertas procesadas (20 %)', 'Errores de evaluación: 2', 'Evaluación finalizada con errores.']],
    ['cancelado', ['Evaluación IA · 8 de 40 ofertas procesadas (20 %)', 'Evaluación cancelada.']],
    ['bloqueado', ['Progreso de evaluación no verificable.', 'No se pudo completar la evaluación.']],
    ['inconsistente', ['Progreso de evaluación no verificable.']],
] as const) {
    test(`estado de evaluación del ciclo: ${caso} @ciclo159`, async ({ page, context }) => {
        await context.route('**/*', ruta => new URL(ruta.request().url()).origin === 'http://127.0.0.1:4350'
            ? ruta.continue() : ruta.abort());
        await page.clock.install();
        await page.goto(`/?ciclo=${caso}`);
        await page.evaluate(() => {
            sessionStorage.setItem('fixture-ciclo', 'ciclo-sintetico');
            sessionStorage.setItem('fixture-ciclo-ia', 'si');
        });
        // Los estados terminales aparecen al terminar el polling de un ciclo ya visible.
        await page.getByRole('button', { name: 'Ejecutar ciclo completo de scraping y evaluación' }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await page.clock.fastForward(501);
        await page.clock.fastForward(2000);
        const modal = page.getByRole('dialog', { name: 'Ciclo completo en progreso' });
        for (const aviso of avisos) await expect(modal.getByText(aviso, { exact: true })).toBeVisible();
        await expect(modal.getByText(/(?:85|100)\s*%/)).toBeHidden();
        if (caso === 'inconsistente') {
            await page.reload();
            await expect(modal.getByText(avisos[0], { exact: true })).toBeVisible();
            await expect(modal.getByText(/%/)).toBeHidden();
        }
    });
}

for (const caso of ['reinicio', 'reemplazado']) {
    test(`conservo la cifra durante un corte, no después de ${caso} @ciclo159`, async ({ page, context }) => {
        await context.route('**/*', ruta => new URL(ruta.request().url()).origin === 'http://127.0.0.1:4350'
            ? ruta.continue() : ruta.abort());
        await page.clock.install();
        await page.goto(`/?ciclo=${caso}`);
        await page.getByRole('button', { name: 'Ejecutar ciclo completo de scraping y evaluación' }).click();
        await page.clock.fastForward(501);
        const modal = page.getByRole('dialog', { name: 'Ciclo completo en progreso' });
        await expect(modal).toBeVisible();
        for (let paso = 0; paso < 3; paso++) await page.clock.fastForward(2000);
        const avance = modal.getByText('Evaluación IA · 8 de 40 ofertas procesadas (20 %)', { exact: true });
        await expect(avance).toBeVisible();
        await page.clock.fastForward(2000);
        await expect(avance).toBeVisible();
        await page.clock.fastForward(2000);
        await expect(modal.getByText('Progreso de evaluación no verificable.', { exact: true })).toBeVisible();
        await expect(modal.getByText(/%/)).toBeHidden();
    });
}

for (const width of [1440, 768, 390]) {
    test(`operaciones simuladas y detalles a ${width}px @controles`, async ({ page, context }) => {
        await context.route('**/*', ruta => new URL(ruta.request().url()).origin === 'http://127.0.0.1:4350'
            ? ruta.continue() : ruta.abort());
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/');
        const registro = page.getByLabel('Llamadas simuladas');
        await page.getByText('Resultados e historial', { exact: true }).click();
        await page.getByText('LinkedIn — Parcial', { exact: true }).first().click();
        await expect(page.getByText('Nuevas: 3 · Actualizadas: 2', { exact: false }).first()).toBeVisible();
        const historia = page.getByText('ciclo_manual ·', { exact: false });
        await historia.click();
        await expect(page.getByText('Duración: 60000 ms', { exact: false })).toBeVisible();
        await historia.click();
        await expect(page.getByText('Duración: 60000 ms', { exact: false })).toBeHidden();
        await expect(registro).not.toContainText('POST');
        await page.getByText('Resultados e historial', { exact: true }).click();
        await page.getByText('Configuración efectiva de búsquedas', { exact: true }).click();
        await page.getByRole('button', { name: 'Actualizar configuración guardada' }).click();
        await expect(registro).not.toContainText('POST');
        await page.getByText('Configuración efectiva de búsquedas', { exact: true }).click();
        if (width > 768) await page.getByRole('button', { name: 'Scrapear LinkedIn', exact: true }).click();
        else await page.getByRole('button', { name: 'Extraer ofertas de LinkedIn', exact: true }).click();
        await expect(registro).toContainText('POST /scraping/linkedin');
        await page.getByRole('button', { name: 'Evaluar ofertas pendientes con IA' }).click();
        await expect(registro).toContainText('POST /evaluacion/ejecutar');
        await expect(page.getByRole('button', { name: 'Evaluar ofertas pendientes con IA' })).toBeEnabled({ timeout: 4000 });
        await page.getByRole('button', { name: 'Revisar fallos', exact: true }).click();
        await expect(page.getByRole('checkbox', { name: 'Sólo últimas evaluaciones fallidas' })).toBeChecked();
        await expect(registro).not.toContainText('POST /evaluacion/reintentar-errores');
        await page.getByRole('button', { name: 'Ejecutar ciclo completo de scraping y evaluación' }).click();
        await expect(registro).toContainText('POST /automatizacion/ejecutar');
        await expect(page.getByRole('dialog', { name: 'Ciclo completo en progreso' })).toBeHidden({ timeout: 5000 });
        // Inspeccionar o ejecutar el ciclo manual no debe programar el cron.
        await expect(registro).not.toContainText('POST /automatizacion/iniciar');
        await expect(registro).not.toContainText('PATCH');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
}
