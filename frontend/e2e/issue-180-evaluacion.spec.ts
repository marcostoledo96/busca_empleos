import { expect, test } from '@playwright/test';

for (const movil of [false, true]) {
    test.describe(movil ? 'móvil' : 'escritorio', () => {
        test.use({ viewport: movil ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: movil });

        test('#180: consulta cuatro filtros y confirma sólo la oferta elegida', async ({ context, page }, info) => {
            const inesperadas: string[] = [];
            await context.route('**/*', ruta => {
                const solicitud = ruta.request();
                const url = new URL(solicitud.url());
                if (url.origin === 'http://127.0.0.1:4350' && solicitud.method() === 'GET' && !url.pathname.startsWith('/api')) {
                    return ruta.continue();
                }
                // Las fuentes remotas no forman parte del escenario.
                if (solicitud.resourceType() !== 'font' && url.origin !== 'https://fonts.googleapis.com') inesperadas.push(solicitud.url());
                return ruta.abort();
            });
            await page.clock.setFixedTime(new Date('2026-10-19T12:00:00.000Z'));
            await page.goto('/?tabla=1&issue180=1');
            const filtros = page.getByRole('group', { name: 'Filtros de evaluación', exact: true });
            const total = page.getByRole('status', { name: 'Total general', exact: true });
            const vista = page.locator('.vista-desktop:visible, .vista-mobile:visible');
            const filas = vista.locator(movil ? '.card-oferta' : 'tbody > tr');
            const fila = (titulo: string) => filas.filter({ hasText: titulo });
            const selector = page.getByRole('combobox', { name: 'Filtrar por plataforma' });
            const escrituras = page.getByLabel('Cuerpos simulados');
            const registro = page.getByText('Registro del fixture', { exact: true });
            const comprobarEncabezado = async () => {
                await expect(filtros.getByRole('button')).toHaveText(['Aprobadas 1', 'Rechazadas 2', 'Sin evaluar 3', 'Con fallo técnico 4']);
                await expect(total).toHaveText('10');
                await expect(page.getByLabel('Filtros secundarios')).toHaveCount(0);
            };
            await comprobarEncabezado();
            await expect(filas).toHaveCount(9);
            await expect(page.getByText(/puede aparecer en más de un filtro/i)).toBeVisible();
            await page.screenshot({ path: info.outputPath('180-cuatro-filtros.png'), animations: 'disabled' });
            await filtros.getByRole('button', { name: 'Aprobadas 1', exact: true }).click();
            await expect(page.getByRole('group', { name: 'Grupos de Aprobadas' })).toHaveCount(0);
            await expect(filas).toHaveCount(1);
            await expect(fila('Angular · 25')).toContainText(/25\s*%/);
            await expect(fila('Angular · 25')).toContainText(/Aprobada/i);
            await filtros.getByRole('button', { name: 'Rechazadas 2', exact: true }).click();
            await expect(filas).toHaveCount(2);
            await expect(fila('Angular · 90')).toContainText(/90\s*%/);
            await expect(fila('Angular · 90')).toContainText(/Rechazada/i);
            await expect(fila('Rechazo histórico')).toContainText(/Rechazada/i);
            await selector.click();
            await page.getByRole('option', { name: 'Computrabajo', exact: true }).click();
            await vista.getByRole('textbox').fill('angular');
            await expect(total).toHaveText('1');
            await expect(filas).toHaveCount(1);
            await expect(fila('Angular · 90')).toBeVisible();
            await page.getByRole('button', { name: 'Mis postulaciones', exact: true }).click();
            await expect(total).toHaveText('1');
            await expect(fila('Angular · 90')).toHaveCount(0);
            await expect(escrituras).toHaveText('[]');
            await page.reload();
            await comprobarEncabezado();
            await filtros.getByRole('button', { name: 'Sin evaluar 3', exact: true }).click();
            for (const titulo of ['Duda histórica', 'Legado', 'Aviso insuficiente']) {
                await expect(fila(titulo).locator('.tag-estado')).toHaveText(/Sin evaluar/i);
            }
            await filtros.getByRole('button', { name: 'Con fallo técnico 4', exact: true }).click();
            await expect(filas).toHaveCount(4);
            await expect(fila('Angular · 25').locator('.tag-estado')).toHaveText(/Aprobada/i);
            for (const titulo of ['Fallo antiguo', 'Fallo sin fecha', 'Otro fallo reciente']) {
                await expect(fila(titulo).locator('.tag-estado')).toHaveText(/Fallo técnico/i);
            }
            await expect(escrituras).toHaveText('[]');
            await page.getByRole('button', { name: 'Revisar fallos', exact: true }).click();
            const revision = page.getByRole('region', { name: 'Selección para reevaluación', exact: true });
            await expect(revision).toBeVisible();
            await expect(fila('Fallo antiguo')).toHaveCount(0);
            await expect(fila('Fallo sin fecha')).toHaveCount(0);
            await expect(fila('Otro fallo reciente')).toBeVisible();
            await expect(fila('Otro fallo reciente').getByRole('checkbox')).not.toBeChecked();
            await fila('Angular · 25').getByRole('checkbox').check();
            const preparar = revision.getByRole('button', { name: 'Volver a evaluar seleccionadas', exact: true });
            const confirmacion = revision.getByRole('region', { name: 'Confirmar reevaluación', exact: true });
            await preparar.click();
            await expect(confirmacion).toContainText('Voy a volver a evaluar 1 oferta');
            await expect(escrituras).toHaveText('[]');
            await expect(confirmacion).toContainText('puede generar llamadas pagas a la IA. No realiza scraping.');
            await confirmacion.scrollIntoViewIfNeeded();
            await page.screenshot({ path: info.outputPath('180-confirmacion-explicita.png'), animations: 'disabled' });
            await confirmacion.getByRole('button', { name: 'Cancelar', exact: true }).click();
            await expect(escrituras).toHaveText('[]');
            await preparar.click();
            await confirmacion.getByRole('button', { name: 'Confirmar reevaluación', exact: true }).click();
            await registro.click();
            await expect.poll(async () => JSON.parse(await escrituras.textContent() || '[]')).toEqual([
                { metodo: 'POST', ruta: '/evaluacion/ejecutar', cuerpo: { ids: [1801] } },
            ]);
            expect(inesperadas).toEqual([]);
        });
    });
}
