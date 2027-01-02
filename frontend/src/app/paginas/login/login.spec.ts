import { Auth } from '@angular/fire/auth';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { DemoService } from '../../servicios/demo.service';
import { Login } from './login';

describe('Acceso Pliegue R4 — estructura y comportamiento', () => {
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

    it('renderiza Pliegue R4 borde a borde sin cabecera ni pie, con el panel Cubierta R3', () => {
        const { raiz } = configurar();
        expect(raiz.querySelectorAll('main[role="main"]').length).toBe(1);
        expect(raiz.querySelector('header')).toBeNull();
        expect(raiz.querySelector('footer')).toBeNull();
        expect(raiz.querySelectorAll('h1').length).toBe(1);

        const marca = raiz.querySelector('.login-pliegue');
        expect(marca?.getAttribute('role')).toBe('img');
        expect(marca?.getAttribute('aria-label')).toBe('Busco Trabajo');
        expect(raiz.querySelector('.login-pliegue-simbolo[aria-hidden="true"] svg')).not.toBeNull();
        expect(raiz.querySelector('.login-wordmark[aria-hidden="true"]')?.textContent?.trim()).toBe('BUSCO_TRABAJO');
        expect(raiz.querySelectorAll('.login-papel').length).toBe(0);
        expect(raiz.querySelectorAll('.login-via-etiqueta').length).toBe(0);

        expect(raiz.querySelector('.login-kicker')?.textContent?.trim()).toBe('Acceso privado');
        expect(raiz.querySelector('.login-kicker .pi-lock')).not.toBeNull();
        expect(raiz.querySelector('h1#login-titulo')?.textContent?.trim()).toBe('Iniciar sesión');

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

    it('restaura el foco en Google tras error o cancelación sin robarlo si el usuario enfocó otro control', async () => {
        let rechazar!: (err: unknown) => void;
        let avisarPopup!: () => void;
        let popupsAbiertos = 0;
        const esperarPopup = () => new Promise<void>(resolve => { avisarPopup = resolve; });
        const authMock = {
            app: { name: 'test-auth' },
            currentUser: null,
            _popupRedirectResolver: {
                async _initialize() {
                    return {
                        registerConsumer(op: { onError: (err: unknown) => void }) {
                            popupsAbiertos += 1;
                            new Promise<never>((_, reject) => { rechazar = reject; }).catch(err => op.onError(err));
                            avisarPopup?.();
                        },
                        unregisterConsumer() {},
                    };
                },
                async _openPopup() { return { window: { closed: false }, close() {} }; },
                async _originValidation() {},
                _isIframeWebStorageSupported(_auth: unknown, cb: (ok: boolean) => void) { cb(true); },
            },
        };
        TestBed.configureTestingModule({
            imports: [Login],
            providers: [
                provideRouter([]),
                { provide: Auth, useValue: authMock },
                { provide: DemoService, useValue: { activarDemo: () => {} } },
            ],
        });
        const fixture = TestBed.createComponent(Login);
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        document.body.appendChild(raiz);
        try {
            const google = raiz.querySelector<HTMLButtonElement>('.login-btn-google')!;
            const tema = raiz.querySelector<HTMLButtonElement>('.login-tema')!;

            // 1. Error con doble disparo durante espera: un solo popup y foco de vuelta en Google.
            google.focus();
            const popup1 = esperarPopup();
            const intentoError = fixture.componentInstance.autenticarConGoogle();
            const segundoIntento = fixture.componentInstance.autenticarConGoogle();
            fixture.detectChanges();
            expect(google.disabled).toBeTrue();
            await popup1;
            expect(popupsAbiertos).toBe(1);
            rechazar({ code: 'auth/network-request-failed' });
            await Promise.all([intentoError, segundoIntento]);
            fixture.detectChanges();
            await fixture.whenStable();
            expect(google.disabled).toBeFalse();
            expect(document.activeElement).toBe(google);
            expect(raiz.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
                'No pude iniciar sesión con Google. Volvé a intentarlo.'
            );

            // 2. Cancelación de popup: sin alerta y el foco vuelve a Google.
            const popup2 = esperarPopup();
            const intentoCancel = fixture.componentInstance.autenticarConGoogle();
            fixture.detectChanges();
            await popup2;
            rechazar({ code: 'auth/popup-closed-by-user' });
            await intentoCancel;
            fixture.detectChanges();
            await fixture.whenStable();
            expect(google.disabled).toBeFalse();
            expect(document.activeElement).toBe(google);
            expect(raiz.querySelector('[role="alert"]')).toBeNull();

            // 3. Usuario enfocó otro control durante la espera: no se le roba el foco.
            const popup3 = esperarPopup();
            const intentoOtroFoco = fixture.componentInstance.autenticarConGoogle();
            fixture.detectChanges();
            tema.focus();
            await popup3;
            rechazar({ code: 'auth/network-request-failed' });
            await intentoOtroFoco;
            fixture.detectChanges();
            await fixture.whenStable();
            expect(document.activeElement).toBe(tema);
        } finally {
            raiz.remove();
        }
    });
});
