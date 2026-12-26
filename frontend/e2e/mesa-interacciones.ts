import { expect, type Page } from '@playwright/test';

const menuMesa = (pagina: Page) => pagina.getByRole('dialog', { name: 'Menú de navegación', exact: true });

export async function abrirLateralMesa(pagina: Page) {
    const disparador = pagina.getByRole('button', { name: 'Abrir menú de navegación', exact: true });
    if (!await disparador.isVisible()) {
        return pagina.getByRole('navigation', { name: 'Navegación principal', exact: true });
    }
    const menu = menuMesa(pagina);
    if (!await menu.isVisible()) await disparador.click();
    return menu;
}

export async function cerrarLateralMesa(pagina: Page) {
    const menu = menuMesa(pagina);
    if (await menu.isVisible()) {
        await menu.getByRole('button', { name: 'Cerrar menú de navegación', exact: true }).click();
        await expect(menu).toBeHidden();
    }
}

export async function abrirPanelMesa(pagina: Page, nombre: 'Extraer ofertas' | 'Operaciones') {
    const panel = pagina.getByRole('dialog', { name: nombre, exact: true });
    if (!await panel.isVisible()) {
        const origen = nombre === 'Operaciones' ? await abrirLateralMesa(pagina) : pagina;
        await origen.getByRole('button', { name: nombre, exact: true }).click();
    }
    await expect(panel).toBeVisible();
    return panel;
}

export async function esperarSincronizadoMesa(pagina: Page) {
    if (await pagina.evaluate(() => matchMedia('(max-width: 600px)').matches)) {
        const lateral = await abrirLateralMesa(pagina);
        await expect(lateral.getByText('Sincronizado', { exact: true })).toBeVisible();
        await cerrarLateralMesa(pagina);
    } else {
        await expect(pagina.getByRole('banner').getByText('Sincronizado', { exact: true })).toBeVisible();
    }
}
