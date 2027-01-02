import { Auth } from '@angular/fire/auth';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { DemoService } from '../../servicios/demo.service';
import { Login } from './login';

describe('Acceso Prensa — estructura y comportamiento', () => {
    const configurar = (motivo?: string) => {
        const demo = jasmine.createSpy('activarDemo');
        TestBed.configureTestingModule({
            imports: [Login],
            providers: [
                provideRouter([]),
                { provide: Auth, useValue: {} },
                { provide: DemoService, useValue: { activarDemo: demo } },
                ...(motivo
                    ? [{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({ motivo }) } } }]
                    : []),
            ],
        });
        const fixture = TestBed.createComponent(Login);
        fixture.detectChanges();
        return { fixture, demo, raiz: fixture.nativeElement as HTMLElement };
    };

    beforeEach(() => {
        document.documentElement.classList.remove('dark');
        localStorage.removeItem('busca-empleos.tema');
    });

    it('renderiza la cubierta Prensa, las dos vías diferenciadas y el pie de crédito', () => {
        const { raiz } = configurar();
        expect(raiz.querySelector('header[role="banner"] .login-marca')?.getAttribute('aria-label')).toBe('Busco Trabajo');
        expect(raiz.querySelector('.login-marca')?.textContent).toContain('| BUSCO_TRABAJO');
        expect(raiz.querySelector('.login-kicker')?.textContent?.trim()).toBe('Acceso privado');
        expect(raiz.querySelector('.login-kicker .pi-lock')).not.toBeNull();
        expect(raiz.querySelector('h1#login-titulo')?.textContent?.trim()).toBe('Iniciar sesión');
        expect(raiz.querySelectorAll('.login-ilustracion[aria-hidden="true"] .login-papel').length).toBe(3);
        expect(raiz.querySelector('.login-papel-frente svg')).not.toBeNull();

        const etiquetas = Array.from(raiz.querySelectorAll('.login-via-etiqueta')).map(el => el.textContent?.trim());
        expect(etiquetas).toEqual(['Con cuenta', 'Sin cuenta']);

        const notaPrivada = raiz.querySelector('#login-nota-privada');
        expect(notaPrivada?.textContent?.trim()).toBe('Reservado al propietario del sistema.');
        const google = raiz.querySelector<HTMLButtonElement>('.login-btn-google')!;
        expect(google.getAttribute('aria-describedby')).toBe('login-nota-privada');
        expect(google.querySelector('.login-accion-flecha')?.getAttribute('aria-hidden')).toBe('true');

        const notaDemo = raiz.querySelector('#login-nota-demo');
        expect(notaDemo?.textContent?.trim()).toBe('La demostración usa datos sintéticos y no accede a información privada.');
        const demo = raiz.querySelector<HTMLButtonElement>('.login-btn-invitado')!;
        expect(demo.getAttribute('aria-describedby')).toBe('login-nota-demo');
        expect(demo.querySelector('.pi-eye')).not.toBeNull();
        expect(demo.querySelector('.login-accion-flecha')?.getAttribute('aria-hidden')).toBe('true');

        expect(raiz.querySelector('footer[role="contentinfo"]')?.textContent?.trim()).toBe('© 2026 Busco Trabajo');
    });

    it('anuncia la espera y bloquea ambas acciones hasta que se pueda retomar el acceso', () => {
        const { fixture, demo, raiz } = configurar();
        // Inyecto el estado del popup, sin abrir Google ni inicializar Firebase.
        fixture.componentInstance.cargando.set(true);
        fixture.detectChanges();
        const google = raiz.querySelector<HTMLButtonElement>('.login-btn-google')!;
        const demostracion = raiz.querySelector<HTMLButtonElement>('.login-btn-invitado')!;
        const estadoSr = raiz.querySelector<HTMLElement>('.login-estado-sr[role="status"]')!;
        expect(google.textContent?.trim()).toBe('Iniciando sesión…');
        expect(google.getAttribute('aria-busy')).toBe('true');
        expect(google.disabled).toBeTrue();
        expect(demostracion.disabled).toBeTrue();
        expect(estadoSr.textContent?.trim()).toBe('Iniciando sesión…');
        demostracion.click();
        expect(demo).not.toHaveBeenCalled();

        fixture.componentInstance.cargando.set(false);
        fixture.componentInstance.error.set('No pude iniciar sesión con Google. Volvé a intentarlo.');
        fixture.detectChanges();
        const alerta = raiz.querySelector('[role="alert"]')!;
        expect(alerta.getAttribute('aria-live')).toBe('assertive');
        expect(alerta.textContent?.trim()).toBe('No pude iniciar sesión con Google. Volvé a intentarlo.');
        expect(estadoSr.textContent?.trim()).toBe('');
        expect(google.textContent?.trim()).toBe('Continuar con Google');
        expect(google.getAttribute('aria-busy')).toBe('false');
        expect(google.disabled).toBeFalse();
        expect(demostracion.disabled).toBeFalse();
        demostracion.click();
        expect(demo).toHaveBeenCalledOnceWith();
    });

    it('conserva el aviso cuando llega motivo=sesion-expirada', () => {
        const { raiz } = configurar('sesion-expirada');
        expect(raiz.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
            'Tu sesión expiró o falta un token válido. Volvé a autenticarte con Google.'
        );
    });

    it('alterna tema claro/oscuro actualizando clase, almacenamiento y etiquetas accesibles', () => {
        const { fixture, raiz } = configurar();
        const boton = raiz.querySelector<HTMLButtonElement>('.login-tema')!;
        expect(boton.getAttribute('aria-label')).toBe('Cambiar a tema oscuro');
        expect(boton.querySelector('.login-tema-texto')?.textContent?.trim()).toBe('Oscuro');
        expect(boton.querySelector('.pi-moon')).not.toBeNull();

        boton.click();
        fixture.detectChanges();
        expect(document.documentElement.classList.contains('dark')).toBeTrue();
        expect(localStorage.getItem('busca-empleos.tema')).toBe('dark');
        expect(boton.getAttribute('aria-label')).toBe('Cambiar a tema claro');
        expect(boton.querySelector('.login-tema-texto')?.textContent?.trim()).toBe('Claro');
        expect(boton.querySelector('.pi-sun')).not.toBeNull();

        boton.click();
        fixture.detectChanges();
        expect(document.documentElement.classList.contains('dark')).toBeFalse();
        expect(localStorage.getItem('busca-empleos.tema')).toBe('light');
    });
});
