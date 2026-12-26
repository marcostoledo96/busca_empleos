import { afterNextRender, Component, ElementRef, inject, Injector, OnDestroy, signal } from '@angular/core';
import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterOutlet, RouterLink, RouterLinkActive, NavigationEnd } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { AuthService } from './servicios/auth.service';
import { DemoService } from './servicios/demo.service';
import type { Dashboard } from './paginas/dashboard/dashboard';
import { environment } from '../environments/environment';

const CLAVE_TEMA = 'busca-empleos.tema';
const MOBILE_BREAKPOINT = 768;

@Component({
    selector: 'app-root',
    imports: [RouterOutlet, RouterLink, RouterLinkActive, NgTemplateOutlet],
    templateUrl: './app.html',
    styleUrl: './app.css'
})
export class App implements OnDestroy {
    private readonly router = inject(Router);
    private readonly documento = inject(DOCUMENT);
    readonly authService = inject(AuthService);
    readonly demoService = inject(DemoService);

    readonly entorno = environment;
    readonly sidebarAbierta = signal(false);
    readonly modoOscuro = signal(false);
    // Expone el estado del modo demo al template.
    readonly esModoDemo = this.demoService.esModoDemo;

    readonly esMobile = signal(false);
    readonly estadoEnMenu = signal(false);
    readonly mesa = signal<Dashboard | null>(null);

    private readonly elemento = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    private readonly inyector = inject(Injector);
    private readonly mediaMesa = this.documento.defaultView!.matchMedia('(max-width: 1220px)');
    private readonly mediaAnterior = this.documento.defaultView!.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`);
    private readonly mediaEstado = this.documento.defaultView!.matchMedia('(max-width: 600px)');
    private elementoFocoPrevio: HTMLElement | null = null;

    constructor() {
        const temaGuardado = localStorage.getItem(CLAVE_TEMA);
        if (temaGuardado === 'dark') {
            this.modoOscuro.set(true);
            this.documento.documentElement.classList.add('dark');
        }

        this.actualizarCorte();
        this.mediaMesa.addEventListener('change', this.actualizarCorte);
        this.mediaAnterior.addEventListener('change', this.actualizarCorte);
        this.mediaEstado.addEventListener('change', this.actualizarCorte);
    }

    readonly actualizarCorte = (): void => {
        const compacto = this.mesa() ? this.mediaMesa.matches : this.mediaAnterior.matches;
        const activo = this.documento.activeElement;
        const estadoEnMenu = this.mediaEstado.matches;
        if (estadoEnMenu !== this.estadoEnMenu()) {
            this.estadoEnMenu.set(estadoEnMenu);
            if (activo?.closest('.mesa-estado-cabecera, .mesa-estado-lateral')) {
                this.despuesDeRender(() => this.elemento.querySelector<HTMLElement>(
                    this.sidebarAbierta() ? '.sidebar-enlace' : '#btn-hamburger'
                )?.focus());
            }
        }
        if (compacto === this.esMobile()) return;
        const enfocarMenu = compacto && !!activo?.closest('.sidebar');
        const enfocarLateral = !compacto && !!activo?.closest('.topbar-hamburger, .mesa-filtros-trigger, .sidebar-cerrar');
        this.esMobile.set(compacto);
        this.sidebarAbierta.set(false);
        if (enfocarMenu || enfocarLateral) {
            this.despuesDeRender(() => this.elemento.querySelector<HTMLElement>(
                enfocarMenu ? '#btn-hamburger' : '.sidebar-enlace'
            )?.focus());
        }
    };

    activarVista(componente: object): void {
        if (!('filtrosMesa' in componente)) return;
        const tablero = componente as Dashboard;
        this.mesa.set(tablero);
        this.documento.body.classList.add('mesa-activa');
        tablero.integradaEnMesa.set(true);
        tablero.menuMesa.subscribe(origen => {
            if (origen) this.abrirSidebar(origen);
            else this.cerrarSidebar(false);
        });
        this.actualizarCorte();
    }

    desactivarVista(): void {
        this.cerrarSidebar(false);
        this.mesa.set(null);
        this.documento.body.classList.remove('mesa-activa');
        this.actualizarCorte();
    }

    ngOnDestroy(): void {
        this.mediaMesa.removeEventListener('change', this.actualizarCorte);
        this.mediaAnterior.removeEventListener('change', this.actualizarCorte);
        this.mediaEstado.removeEventListener('change', this.actualizarCorte);
        this.documento.body.classList.remove('mesa-activa');
    }

    readonly nombreSeccion = toSignal(
        this.router.events.pipe(
            filter(e => e instanceof NavigationEnd),
            startWith(null),
            map(() => this.router.url.startsWith('/preferencias') ? 'PREFERENCIAS' : 'DASHBOARD')
        ),
        { initialValue: 'DASHBOARD' }
    );

    // Controla si la ruta actual es la página de login.
    // Cuando es true, el template oculta el sidebar, topbar y footer.
    readonly esPaginaLogin = toSignal(
        this.router.events.pipe(
            filter(e => e instanceof NavigationEnd),
            startWith(null),
            map(() => this.router.url === '/login' || this.router.url.startsWith('/login?'))
        ),
        { initialValue: false }
    );

    saltarABusqueda(evento: Event): void {
        const buscador = this.elemento.querySelector<HTMLElement>('.mesa-consulta .filtro-busqueda, .vista-lista .vista-mobile .filtro-busqueda, app-tabla-ofertas:not(.vista-lista) .vista-desktop .filtro-busqueda');
        if (!buscador) return;
        evento.preventDefault();
        buscador.focus();
    }

    toggleSidebar(): void {
        if (this.sidebarAbierta()) this.cerrarSidebar();
        else this.abrirSidebar(this.elemento.querySelector<HTMLElement>('#btn-hamburger'));
    }

    private abrirSidebar(origen: HTMLElement | null): void {
        this.elementoFocoPrevio = origen;
        this.sidebarAbierta.set(true);
        this.despuesDeRender(() => {
            if (this.sidebarAbierta()) this.elemento.querySelector<HTMLElement>('.sidebar-enlace')?.focus();
        });
    }

    cerrarSidebar(restaurar = true): void {
        if (!this.sidebarAbierta()) return;
        this.sidebarAbierta.set(false);
        const origen = this.elementoFocoPrevio;
        this.elementoFocoPrevio = null;
        if (restaurar && origen) this.despuesDeRender(() => {
            const destino = origen.getClientRects().length ? origen : this.elemento.querySelector<HTMLElement>('.sidebar-enlace');
            destino?.focus();
        });
    }

    private despuesDeRender(accion: () => void): void {
        afterNextRender({ write: accion }, { injector: this.inyector });
    }

    toggleTema(): void {
        const activarOscuro = !this.modoOscuro();
        this.modoOscuro.set(activarOscuro);
        if (activarOscuro) {
            this.documento.documentElement.classList.add('dark');
            localStorage.setItem(CLAVE_TEMA, 'dark');
        } else {
            this.documento.documentElement.classList.remove('dark');
            localStorage.setItem(CLAVE_TEMA, 'light');
        }
    }

    cerrarSesion(): void {
        // En modo demo, salir del modo en lugar de cerrar sesión de Firebase.
        if (this.demoService.esModoDemo()) {
            this.demoService.desactivarDemo();
            return;
        }
        this.authService.logout().subscribe();
    }

    // Maneja el teclado dentro del sidebar (Escape para cerrar, Tab para focus trap).
    onSidebarKeydown(evento: KeyboardEvent): void {
        if (!this.esMobile() || !this.sidebarAbierta()) return;

        if (evento.key === 'Escape') {
            evento.preventDefault();
            this.cerrarSidebar();
            return;
        }

        if (evento.key === 'Tab') {
            this.manejarFocusTrap(evento);
        }
    }

    // Implementa focus trap: el Tab no sale del sidebar.
    private manejarFocusTrap(evento: KeyboardEvent): void {
        const enlaces = Array.from(this.elemento.querySelectorAll<HTMLElement>(
            '.sidebar :is(a[href], button:not(:disabled), summary)'
        )).filter(elemento => elemento.getClientRects().length);
        if (enlaces.length === 0) return;

        const primero = enlaces[0];
        const ultimo = enlaces[enlaces.length - 1];

        if (evento.shiftKey) {
            // Shift+Tab en el primer elemento → ir al último.
            if (this.documento.activeElement === primero) {
                evento.preventDefault();
                ultimo.focus();
            }
        } else {
            // Tab en el último elemento → ir al primero.
            if (this.documento.activeElement === ultimo) {
                evento.preventDefault();
                primero.focus();
            }
        }
    }
}
