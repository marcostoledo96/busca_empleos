import { Component } from '@angular/core';

@Component({
    selector: 'app-atribucion-adzuna',
    template: `<a class="tag-plataforma-origen" href="https://www.adzuna.co.uk" target="_blank" rel="noopener noreferrer">Adzuna</a>`,
    styles: `
        a { min-width: 116px; min-height: 23px; }

        @media screen {
            :host-context(.tabla-mesa) a,
            :host-context(app-detalle-oferta) a {
                --primary: var(--mesa-ring);
                min-width: 0;
                max-width: 100%;
                min-height: 24px;
                justify-content: flex-start;
                gap: 5px;
                padding: 0;
                background: transparent;
                border-color: transparent;
                color: var(--mesa-ink);
                font: 700 11px/1.25 var(--font-mono);
                letter-spacing: 0.015em;
            }

            :host-context(.tabla-mesa) a::after,
            :host-context(app-detalle-oferta) a::after {
                content: '';
                width: 10px;
                height: 10px;
                background: currentColor;
                clip-path: polygon(22% 0, 100% 0, 100% 78%, 83% 78%, 83% 30%, 12% 100%, 0 88%, 70% 17%, 22% 17%);
            }

            :host-context(.tabla-mesa) a:hover,
            :host-context(app-detalle-oferta) a:hover { background: var(--mesa-soft); }
        }
    `
})
export class AtribucionAdzuna {}
