import { Component } from '@angular/core';

@Component({
    selector: 'app-atribucion-adzuna',
    template: `<a href="https://www.adzuna.co.uk" target="_blank" rel="noopener noreferrer">Adzuna</a>`,
    styles: `
        a {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 116px;
            min-height: 23px;
            border: 1px solid var(--outline);
            border-radius: var(--radius-sm);
            background: var(--surface);
            color: var(--on-surface);
            font: 700 0.6875rem var(--font-mono);
        }
    `
})
export class AtribucionAdzuna {}
