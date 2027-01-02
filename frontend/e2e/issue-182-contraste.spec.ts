import { expect, test } from '@playwright/test';

for (const colorScheme of ['light', 'dark'] as const) test.describe(colorScheme, () => {
    test.use({ colorScheme });
    test(`contraste efectivo y favicons locales con esquema ${colorScheme}`, async ({ context, page }) => {
        const bloqueadas: string[] = [];
        await context.route('**/*', ruta => {
            const { origin, pathname } = new URL(ruta.request().url());
            if (origin === 'http://127.0.0.1:4350' && !pathname.startsWith('/api') && ruta.request().method() === 'GET') return ruta.continue();
            bloqueadas.push(origin);
            return ruta.abort();
        });
        await context.addInitScript(tema => localStorage.setItem('busca-empleos.tema', tema), colorScheme);
        await page.goto('/?mesa=1&tabla=1&issue180=1');
        await expect(page.getByRole('heading', { name: 'Mesa de revisión' })).toBeVisible();
        await expect(page.locator('.vista-desktop .tag-estado').first()).toBeVisible();
        const muestras = await page.evaluate(() => {
            const rgb = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
            const luz = (canales: number[]) => canales.slice(0, 3).reduce((total, canal, i) => {
                const s = canal / 255;
                return total + [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
            }, 0);
            const relacion = (fg: string, bg: string) => {
                const [a, b] = [luz(rgb(fg)), luz(rgb(bg))].sort((a, b) => b - a);
                return (a + 0.05) / (b + 0.05);
            };
            return ['.dashboard-titulo', '.indice-util button', '.indice-op button[data-indice-act="ciclo"]',
                '.sidebar-enlace.nav-activo', '.vista-desktop th', '.vista-desktop .tag-estado',
                '.vista-desktop .titulo-ubicacion', '.indice-states button[data-indice-filter="aprobada"]',
                '.indice-states button[data-indice-filter="rechazada"]',
                '.indice-states button[data-indice-filter="fallo_tecnico"]'].map(selector => {
                const el = document.querySelector(selector);
                if (!el) throw new Error(`No encontré la muestra de contraste: ${selector}`);
                let bg = 'rgba(0, 0, 0, 0)';
                for (let actual: Element | null = el; actual; actual = actual.parentElement) {
                    bg = getComputedStyle(actual).backgroundColor;
                    const canales = rgb(bg);
                    if (canales.length === 3 || canales[3] === 1) break;
                }
                const fg = getComputedStyle(el).color;
                return { selector, fg, bg, ratio: relacion(fg, bg) };
            });
        });
        for (const muestra of muestras) expect(muestra.ratio, JSON.stringify(muestra)).toBeGreaterThanOrEqual(4.5);

        for (const recarga of [false, true]) {
            if (recarga) await page.reload();
            const referencias = await page.evaluate(async () => Promise.all(
                [...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')]
                    .filter(link => !!link.media && matchMedia(link.media).matches)
                    .map(async link => {
                        const res = await fetch(link.href);
                        const imagen = await createImageBitmap(await res.blob());
                        return { archivo: new URL(link.href).pathname, version: new URL(link.href).search, ok: res.ok, tipo: res.headers.get('Content-Type'), ancho: imagen.width, alto: imagen.height };
                    }),
            ));
            const nombre = colorScheme === 'light' ? 'claro' : 'oscuro';
            expect(referencias).toEqual([16, 32].map(tamano => ({
                archivo: `/favicon-${nombre}-${tamano}.png`, version: '?v=182', ok: true, tipo: 'image/png', ancho: tamano, alto: tamano,
            })));
        }
        expect(bloqueadas).toEqual([]);
    });
});
