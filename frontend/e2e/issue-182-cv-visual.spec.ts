import { expect, test } from '@playwright/test';

const rutaCv = '/cv?mesa=1&rutas=1&visual=1';
const borrador = 'Preparo un documento para revisar, no una certificación automática de mis datos. El borrador vive sólo en memoria: no guarda el CV base ni las preferencias y se pierde al salir.';
const discrepancias = 'Hay dos fuentes y posibles discrepancias. No resuelvo diferencias automáticamente. Comparo los originales y decido qué incluir, sin duplicar hechos.';
const faltantes = 'Faltan datos de nombre o contacto. Puedo completarlos manualmente antes de imprimir.';

for (const tema of ['light', 'dark'] as const) test.describe(tema, () => {
    test.use({ colorScheme: tema });
    test.beforeEach(async ({ context, page }) => {
        await context.route('**/*', ruta => {
            const { origin, pathname } = new URL(ruta.request().url());
            return origin === 'http://127.0.0.1:4350' && !pathname.startsWith('/api') && ruta.request().method() === 'GET'
                ? ruta.continue() : ruta.abort();
        });
        await context.addInitScript(tema => localStorage.setItem('busca-empleos.tema', tema), tema);
        await page.goto(rutaCv);
        await expect(page.locator('html')).toHaveClass(tema === 'dark' ? 'dark' : '');
        await expect(page.getByRole('textbox', { name: 'Nombre', exact: true })).toHaveValue('Candidatura sintética');
    });

    test('presenta los avisos exactos en un único panel neutro y legible', async ({ page }) => {
        const avisos = page.getByRole('complementary', { name: 'Revisión de datos' });
        await expect(avisos.getByText(borrador, { exact: true })).toBeVisible();
        await expect(avisos.getByText(discrepancias, { exact: true })).toBeVisible();
        await expect(avisos.locator('strong')).toHaveText('Hay dos fuentes y posibles discrepancias.');
        await expect(avisos.getByText(faltantes, { exact: true })).toBeVisible();
        await page.getByRole('textbox', { name: 'Contacto y ubicación (texto libre)' }).fill('Contacto sintético');
        await expect(avisos.getByText(faltantes, { exact: true })).toHaveCount(0);
        await page.getByRole('textbox', { name: 'Contacto y ubicación (texto libre)' }).clear();
        await expect(avisos.getByText(faltantes, { exact: true })).toBeVisible();

        const estilo = await avisos.evaluate(el => {
            const panel = getComputedStyle(el);
            const luminancia = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).reduce((suma, canal, i) => {
                const s = Number(canal) / 255;
                return suma + [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
            }, 0);
            const fondo = luminancia(panel.backgroundColor);
            return {
                bordes: [panel.borderTop, panel.borderRight, panel.borderBottom, panel.borderLeft],
                contraste: [...el.querySelectorAll('h2, p, strong')].map(texto => {
                    const frente = luminancia(getComputedStyle(texto).color);
                    return (Math.max(frente, fondo) + 0.05) / (Math.min(frente, fondo) + 0.05);
                }),
            };
        });
        expect(estilo.bordes[0]).toMatch(/^0px none /);
        await expect(avisos).toHaveCSS('background-color', tema === 'dark' ? 'rgb(32, 32, 32)' : 'rgb(246, 246, 245)');
        expect(new Set(estilo.bordes).size).toBe(1);
        for (const contraste of estilo.contraste) expect(contraste).toBeGreaterThanOrEqual(4.5);
        const titulo = avisos.getByRole('heading', { name: 'Revisión de datos', exact: true });
        await expect(titulo).toBeVisible();
        await expect(titulo.locator('.pi')).toHaveAttribute('aria-hidden', 'true');
    });

    test('ajusta los grupos y conserva objetivos táctiles y acceso por teclado', async ({ page }) => {
        const editor = page.locator('.cv-editor');
        const titulo = page.getByRole('heading', { name: 'Preparar mi CV', level: 1 });
        await expect(titulo).toHaveCSS('font-family', /^Inter,/);
        expect(await page.evaluate(async () => {
            await document.fonts.ready;
            return [...document.fonts].some(fuente => fuente.family === 'Inter' && fuente.status === 'loaded');
        })).toBe(true);
        await expect(editor.getByRole('heading', { level: 2 })).toHaveText([
            '01 / Datos personales', '02 / Contenido y enfoque', '03 / Seleccionar y editar bloques',
            '04 / Orden de las secciones', 'Fuentes para comparar', '05 / Mi revisión',
        ]);
        const datos = editor.getByRole('region', { name: '01 / Datos personales' });
        const enfoque = editor.getByRole('region', { name: '02 / Contenido y enfoque' });
        for (const ancho of [1440, 1366, 1024, 768, 390, 320]) {
            await page.setViewportSize({ width: ancho, height: 900 });
            await expect(page.locator('#recargar-fuentes')).toHaveCSS('width', '222px');
            const [izquierda, derecha] = await Promise.all([datos.boundingBox(), enfoque.boundingBox()]);
            expect(izquierda, `${ancho}px, datos`).not.toBeNull();
            expect(derecha, `${ancho}px, enfoque`).not.toBeNull();
            if (ancho > 768) {
                expect(derecha!.y, `${ancho}px, dos columnas`).toBe(izquierda!.y);
                expect(derecha!.width / izquierda!.width, `${ancho}px, proporción`).toBeGreaterThan(1.2);
                expect(derecha!.x - izquierda!.x - izquierda!.width, `${ancho}px, separación`).toBe(28);
            } else {
                expect(derecha!.y, `${ancho}px, una columna`).toBeGreaterThan(izquierda!.y + izquierda!.height);
                expect(derecha!.width, `${ancho}px, ancho de columna`).toBe(izquierda!.width);
            }
            expect(await editor.evaluate(el => el.scrollWidth - el.clientWidth), `${ancho}px, desborde del editor`).toBe(0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth), `${ancho}px, desborde de página`).toBe(ancho);
        }

        await expect(datos).toHaveCSS('border-left-width', '0px');
        await expect(datos).toHaveCSS('border-top-width', '2px');
        await expect(datos.getByRole('heading')).toHaveCSS('border-bottom-width', '0px');
        const tinta = tema === 'dark' ? 'rgb(255, 255, 255)' : 'rgb(19, 19, 19)';
        const papel = tema === 'dark' ? 'rgb(19, 19, 19)' : 'rgb(255, 255, 255)';
        const recargar = page.locator('#recargar-fuentes');
        await expect(recargar).toHaveCSS('background-color', tinta);
        await expect(recargar).toHaveCSS('height', '44px');
        await expect(recargar).toHaveCSS('color', papel);
        for (const fila of await editor.locator('.cv-orden').all()) {
            const flechas = fila.getByRole('button');
            await expect(flechas).toHaveCount(2);
            const [a, b] = await Promise.all([flechas.first().boundingBox(), flechas.last().boundingBox()]);
            expect([a!.width, b!.width, b!.x - a!.x, b!.y - a!.y]).toEqual([44, 44, 50, 0]);
        }
        const nombre = datos.getByRole('textbox', { name: 'Nombre', exact: true });
        const contacto = datos.getByRole('textbox', { name: 'Contacto y ubicación (texto libre)' });
        const selector = enfoque.getByRole('combobox', { name: 'Enfoque laboral' });
        const subir = editor.getByRole('button', { name: 'Subir Experiencia, proyectos, educación e idiomas' });
        const fuentes = editor.getByText('CV base guardado, original completo', { exact: true });
        for (const objetivo of [nombre, selector, subir, fuentes]) {
            const caja = await objetivo.boundingBox();
            expect(caja?.height).toBeGreaterThanOrEqual(44);
            expect(caja?.width).toBeGreaterThanOrEqual(44);
        }
        await nombre.focus();
        await page.keyboard.press('Tab');
        await expect(contacto).toBeFocused();
        await expect(contacto).toHaveCSS('outline-style', 'solid');
        await expect(contacto).toHaveCSS('outline-width', '2px');
        await fuentes.focus();
        await page.keyboard.press('Enter');
        await expect(editor.locator('#fuente-cv')).toBeVisible();
        await page.locator('#confirmar-revision').check();
        await page.locator('#ver-previa').click();
        await expect(page.locator('#imprimir-cv')).toHaveCSS('background-color', tinta);
        for (const secundario of [recargar, page.locator('#volver-editar')]) {
            await expect(secundario).toHaveCSS('background-color', papel);
            await expect(secundario).toHaveCSS('border-top-color', tinta);
        }
    });
});
