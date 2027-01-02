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

export async function abrirPanelMesa(
    pagina: Page,
    nombre: 'Extraer ofertas' | 'Evaluar pendientes' | 'Realizar ciclo completo' | 'Más operaciones' | 'Operaciones' | 'Diagnósticos'
) {
    const titulo = nombre === 'Operaciones' ? 'Más operaciones' : nombre;
    const panel = pagina.getByRole('dialog', { name: titulo, exact: true });
    if (!await panel.isVisible()) {
        if (nombre === 'Diagnósticos') {
            const lateral = await abrirLateralMesa(pagina);
            await lateral.getByRole('button', { name: /^Diagnósticos\b/ }).click();
        } else {
            await pagina.getByRole('main').getByRole('button', { name: titulo, exact: true }).click();
        }
    }
    await expect(panel).toBeVisible();
    return panel;
}

export async function esperarSincronizadoMesa(pagina: Page) {
    await expect(pagina.getByRole('main').getByText('Sincronizado', { exact: true })).toBeVisible({ timeout: 5000 });
}

export async function abrirFiltrosMesa(pagina: Page) {
    const contenido = pagina.getByRole('main');
    const grupo = contenido.getByRole('group', { name: 'Filtros de evaluación', exact: true });
    if (!await grupo.isVisible()) await contenido.getByRole('button', { name: 'Filtros', exact: true }).click();
    await expect(grupo).toBeVisible();
    return grupo;
}

export async function abrirPanelFiltrosMesa(pagina: Page) {
    const disparador = pagina.getByRole('button', { name: 'Filtros', exact: true });
    if (await disparador.getAttribute('aria-expanded') !== 'true') await disparador.click();
    await expect(disparador).toHaveAttribute('aria-expanded', 'true');
    return pagina.locator('#filtros-mesa');
}

export async function cerrarFiltrosMesa(pagina: Page) {
    const disparador = pagina.getByRole('button', { name: 'Filtros', exact: true });
    if (await disparador.getAttribute('aria-expanded') === 'true') await disparador.click();
}
