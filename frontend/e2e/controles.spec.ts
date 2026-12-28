import { test, expect, type Page } from '@playwright/test';

async function pausarReloj(page: Page) {
    const inicio = new Date('2026-01-15T18:00:00Z');
    await page.clock.install({ time: inicio });
    await page.clock.pauseAt(new Date(inicio.getTime() + 60000));
}

for (const width of [1440, 768, 390, 320, 720]) for (const tema of ['claro', 'oscuro']) {
    test(`progreso del lote del ciclo y recarga a ${width}px en ${tema} @ciclo159`, async ({ page, context }) => {
        await context.route('**/*', ruta => new URL(ruta.request().url()).origin === 'http://127.0.0.1:4350'
            ? ruta.continue() : ruta.abort());
        await page.setViewportSize({ width, height: width === 720 ? 450 : 900 });
        await pausarReloj(page);
        await page.goto(`/?ciclo=activo&tema=${tema}`);
        if (tema === 'oscuro') await expect(page.locator('html')).toHaveClass(/\bdark\b/);
        else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
        await page.getByRole('button', { name: 'Ejecutar ciclo completo de scraping y evaluación' }).click();
        const modal = page.getByRole('dialog', { name: 'Ciclo completo en progreso' });
        await expect(modal).toBeVisible();
        for (const tecla of ['Tab', 'Shift+Tab', 'Escape']) {
            await page.keyboard.press(tecla);
            expect(await modal.evaluate(el => el.contains(document.activeElement))).toBe(true);
        }
        await page.clock.fastForward(501);
        await page.clock.fastForward(2000);
        await expect(modal.getByText('LinkedIn', { exact: true })).toBeVisible();
        await expect(modal.getByText('Guardando en BD', { exact: true })).toBeVisible();
        await expect(modal.getByText(/Avance ponderado/)).toBeVisible();
        const barra = modal.locator('.overlay-progreso__barra');
        const relleno = barra.locator('.overlay-progreso__relleno');
        await expect(relleno).toHaveAttribute('style', /width:\s*40%/);
        await page.clock.fastForward(2000);
        await expect(modal.getByText('Preparando evaluación…', { exact: true })).toBeVisible();
        await expect(modal.getByText(/%/)).toBeHidden();
        await expect(barra).toBeHidden();
        await page.clock.fastForward(2000);
        const avance = 'Evaluación IA · 8 de 40 ofertas procesadas (20 %)';
        const lineaIA = modal.getByRole('status').getByText(avance, { exact: true });
        await expect(lineaIA).toBeVisible();
        await expect(barra).toBeVisible();
        await expect(relleno).toHaveAttribute('style', /width:\s*20%/);
        await expect(lineaIA.locator('span')).toHaveCSS('white-space', 'nowrap');
        await expect(modal.getByText('Aprobadas: 3', { exact: true })).toBeVisible();
        await expect(modal.getByText('Rechazadas: 2', { exact: true })).toBeVisible();
        await expect(modal.getByText('Fallos técnicos: 2', { exact: true })).toBeVisible();
        await expect(modal.getByText('Avisos insuficientes: 1', { exact: true })).toBeVisible();
        await expect(modal.getByText('Sin procesar: 32', { exact: true })).toBeVisible();
        if (width >= 720) expect(await lineaIA.evaluate(el => {
            const rango = document.createRange();
            rango.selectNodeContents(el);
            return new Set([...rango.getClientRects()].map(rect => rect.top)).size;
        })).toBe(1);
        await expect(modal.getByText('85%')).toBeHidden();
        expect(await modal.locator('.overlay-carga__cuadro').evaluate(el => {
            const rect = el.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
                && el.scrollWidth <= el.clientWidth;
        })).toBe(true);
        await page.clock.fastForward(2000);
        const avanceSiguiente = 'Evaluación IA · 16 de 40 ofertas procesadas (40 %)';
        await expect(modal.getByText(avanceSiguiente, { exact: true })).toBeVisible();
        await expect(relleno).toHaveAttribute('style', /width:\s*40%/);
        await expect(modal.getByText('Sin procesar: 24', { exact: true })).toBeVisible();
        await page.reload();
        await expect(modal.getByText(avanceSiguiente, { exact: true })).toBeVisible();
        await expect(relleno).toHaveAttribute('style', /width:\s*40%/);
        await expect(modal.getByText('Sin procesar: 24', { exact: true })).toBeVisible();
    });
}

for (const [caso, avisos] of [
    ['exito', ['Ciclo finalizado.', 'Evaluación finalizada.', 'Evaluación IA · 40 de 40 ofertas procesadas (100 %)', 'Aprobadas: 19', 'Rechazadas: 19', 'Sin aplicar por cambios: 1']],
    ['parcial', ['Ciclo con resultados parciales.', 'Evaluación finalizada.', 'Evaluación IA · 40 de 40 ofertas procesadas (100 %)']],
    ['cero', ['Ciclo finalizado sin resultados de extracción.', 'No hay ofertas pendientes para evaluar.', 'Evaluación finalizada.']],
    ['error', ['Ciclo con errores.', 'Evaluación IA · 8 de 40 ofertas procesadas (20 %)', 'Fallos técnicos: 2', 'Evaluación finalizada con errores.']],
    ['cancelado', ['Ciclo cancelado.', 'Evaluación IA · 8 de 40 ofertas procesadas (20 %)', 'Evaluación cancelada.', 'Sin procesar: 32']],
    ['bloqueado', ['Progreso de evaluación no verificable.', 'No se pudo completar la evaluación.']],
    ['inconsistente', ['Progreso de evaluación no verificable.']],
] as const) {
    test(`estado de evaluación del ciclo: ${caso} @ciclo159`, async ({ page, context }) => {
        await context.route('**/*', ruta => new URL(ruta.request().url()).origin === 'http://127.0.0.1:4350'
            ? ruta.continue() : ruta.abort());
        await pausarReloj(page);
        await page.goto(`/?ciclo=${caso}`);
        const ejecutar = page.getByRole('button', { name: 'Ejecutar ciclo completo de scraping y evaluación' });
        await ejecutar.click();
        const modal = page.getByRole('dialog', { name: 'Ciclo completo en progreso' });
        await expect(modal).toBeVisible();
        await page.clock.fastForward(501);
        for (let paso = 0; paso < 3; paso++) await page.clock.fastForward(2000);
        if (caso !== 'inconsistente') {
            const avance = ['cero', 'bloqueado'].includes(caso) ? 'Preparando evaluación…'
                : 'Evaluación IA · 8 de 40 ofertas procesadas (20 %)';
            await expect(modal.getByText(avance, { exact: true })).toBeVisible();
            await page.clock.fastForward(2000);
        }
        for (const aviso of avisos) await expect(modal.getByText(aviso, { exact: true })).toBeVisible();
        await expect(modal.getByText(/85\s*%/)).toBeHidden();
        if (caso !== 'exito' && caso !== 'parcial') await expect(modal.getByText(/100\s*%/)).toBeHidden();
        if (['cero', 'bloqueado', 'inconsistente'].includes(caso)) await expect(modal.locator('.overlay-progreso__barra')).toBeHidden();
        if (caso === 'inconsistente') {
            await page.reload();
            await expect(modal.getByText(avisos[0], { exact: true })).toBeVisible();
            await expect(modal.getByText(/%/)).toBeHidden();
        } else {
            await page.clock.fastForward(1200);
            await expect(modal).toBeHidden();
            await expect(ejecutar).toBeFocused();
            await page.reload();
            await expect(ejecutar).toBeEnabled();
            await expect(modal).toBeHidden();
        }
    });
}

for (const caso of ['reinicio', 'reemplazado']) {
    test(`conservo la cifra durante un corte, no después de ${caso} @ciclo159`, async ({ page, context }) => {
        await context.route('**/*', ruta => new URL(ruta.request().url()).origin === 'http://127.0.0.1:4350'
            ? ruta.continue() : ruta.abort());
        await pausarReloj(page);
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
