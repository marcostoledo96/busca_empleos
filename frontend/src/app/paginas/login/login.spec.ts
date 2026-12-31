import { Auth } from '@angular/fire/auth';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { DemoService } from '../../servicios/demo.service';
import { Login } from './login';

describe('Acceso — estados de la Mesa de revisión', () => {
    it('anuncia la espera y bloquea ambas acciones hasta que se pueda retomar el acceso', () => {
        const demo = jasmine.createSpy('activarDemo');
        TestBed.configureTestingModule({
            imports: [Login],
            providers: [provideRouter([]), { provide: Auth, useValue: {} },
                { provide: DemoService, useValue: { activarDemo: demo } }],
        });
        const fixture = TestBed.createComponent(Login);
        // Inyecto el estado del popup, sin abrir Google ni inicializar Firebase.
        fixture.componentInstance.cargando.set(true);
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        const google = raiz.querySelector<HTMLButtonElement>('.login-btn-google')!;
        const demostracion = raiz.querySelector<HTMLButtonElement>('.login-btn-invitado')!;
        expect(google.textContent?.trim()).toBe('Iniciando sesión…');
        expect(google.getAttribute('aria-busy')).toBe('true');
        expect(google.disabled).toBeTrue();
        expect(demostracion.disabled).toBeTrue();
        demostracion.click();
        expect(demo).not.toHaveBeenCalled();

        fixture.componentInstance.cargando.set(false);
        fixture.componentInstance.error.set('No pude iniciar sesión con Google. Volvé a intentarlo.');
        fixture.detectChanges();
        expect(raiz.querySelector('[role="alert"]')?.textContent?.trim()).toBe('No pude iniciar sesión con Google. Volvé a intentarlo.');
        expect(google.textContent?.trim()).toBe('Continuar con Google');
        expect(google.getAttribute('aria-busy')).toBe('false');
        expect(google.disabled).toBeFalse();
        expect(demostracion.disabled).toBeFalse();
        demostracion.click();
        expect(demo).toHaveBeenCalledOnceWith();
    });
});
