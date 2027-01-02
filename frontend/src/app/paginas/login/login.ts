import { afterNextRender, Component, DOCUMENT, ElementRef, inject, Injector, OnDestroy, signal, viewChild } from '@angular/core';
import { Auth, GoogleAuthProvider, signInWithPopup } from '@angular/fire/auth';
import { ActivatedRoute, Router } from '@angular/router';
import { DemoService } from '../../servicios/demo.service';

@Component({
    selector: 'app-login',
    imports: [],
    templateUrl: './login.html',
    styleUrl: './login.css'
})
export class Login implements OnDestroy {
    private readonly auth = inject(Auth);
    private readonly router = inject(Router);
    private readonly ruta = inject(ActivatedRoute, { optional: true });
    private readonly documento = inject(DOCUMENT);
    private readonly inyector = inject(Injector);
    private readonly demoService = inject(DemoService);
    private readonly btnGoogle = viewChild<ElementRef<HTMLButtonElement>>('btnGoogle');
    private destruido = false;

    readonly cargando = signal(false);
    readonly error = signal<string | null>(
        this.ruta?.snapshot.queryParamMap.get('motivo') === 'sesion-expirada'
            ? 'Tu sesión expiró o falta un token válido. Volvé a autenticarte con Google.'
            : null
    );

    ngOnDestroy(): void {
        this.destruido = true;
    }

    // Expone el estado del tema para el toggle dentro de la página de login.
    // Lee directamente del <html> para ser consistente con App.
    get esModoOscuro(): boolean {
        return this.documento.documentElement.classList.contains('dark');
    }

    toggleTema(): void {
        const html = this.documento.documentElement;
        if (html.classList.contains('dark')) {
            html.classList.remove('dark');
            localStorage.setItem('busca-empleos.tema', 'light');
        } else {
            html.classList.add('dark');
            localStorage.setItem('busca-empleos.tema', 'dark');
        }
    }

    async autenticarConGoogle(): Promise<void> {
        if (this.cargando()) return;
        this.cargando.set(true);
        this.error.set(null);
        let restaurarFoco = false;

        try {
            const proveedor = new GoogleAuthProvider();
            await signInWithPopup(this.auth, proveedor);
            // El AuthGuard del Prompt 2 ya detectará que hay sesión activa.
            // Por ahora redirigimos directo al dashboard.
            await this.router.navigateByUrl('/');
        } catch (err: unknown) {
            restaurarFoco = true;
            // El código 'auth/popup-closed-by-user' no es un error real: el usuario
            // cerró el popup sin completar. No mostramos mensaje en ese caso.
            const codigoError = (err as { code?: string }).code ?? '';
            if (codigoError !== 'auth/popup-closed-by-user') {
                this.error.set('No pude iniciar sesión con Google. Volvé a intentarlo.');
            }
        } finally {
            this.cargando.set(false);
            if (restaurarFoco && !this.destruido) {
                this.restaurarFocoEnGoogle();
            }
        }
    }

    private restaurarFocoEnGoogle(): void {
        afterNextRender({
            write: () => {
                if (this.destruido || this.cargando()) return;
                const boton = this.btnGoogle()?.nativeElement;
                if (!boton || boton.disabled) return;
                const activo = this.documento.activeElement;
                const focoLibre = !activo
                    || activo === this.documento.body
                    || activo === this.documento.documentElement
                    || activo === boton;
                if (focoLibre) {
                    boton.focus();
                }
            }
        }, { injector: this.inyector });
    }

    // Activa el modo demo y navega al dashboard sin autenticación con Firebase.
    entrarComoInvitado(): void {
        this.demoService.activarDemo();
    }
}
