'use strict';

// Respuestas v33 al mismo aviso/perfil de la muestra histórica. No modifico sus etiquetas v32.
const CITAS_APROBACION = {
    1: ['SQL', 'stack_tecnologico'],
    2: ['Soporte IT', 'perfil_profesional', 'Soporte IT.'],
    3: ['Angular', 'stack_tecnologico'],
    5: ['TypeScript', 'stack_tecnologico'],
    7: ['React', 'stack_tecnologico'],
    8: ['Junior', 'nivel_real_seniority'],
    9: ['Analista QA Junior', 'perfil_profesional', 'Analista QA Junior.'],
    10: ['JavaScript', 'stack_tecnologico'],
    13: ['Angular', 'stack_tecnologico'],
    15: ['TypeScript', 'stack_tecnologico'],
    16: ['JavaScript', 'stack_tecnologico'],
    25: ['Angular', 'stack_tecnologico'],
    27: ['Soporte de aplicaciones', 'perfil_profesional', 'Soporte de aplicaciones.'],
    28: ['Soporte de aplicaciones', 'perfil_profesional', 'Soporte de aplicaciones.'],
    30: ['SQL', 'stack_tecnologico'],
};

function respuestaCompactaDeMuestra(caso) {
    if (!caso.respuesta_ia_simulada) return null;
    const numero = Number(caso.id.slice(5, 7));
    if ([14, 18, 24].includes(numero)) return null;
    const anterior = JSON.parse(caso.respuesta_ia_simulada);
    const cita = CITAS_APROBACION[numero];
    if (cita) {
        const [r, campo, c = r] = cita;
        return { m: true, p: anterior.porcentaje, r, o: r, c: [campo, c] };
    }
    // No convierto preferencias, tecnologías no declaradas ni omisiones del aviso en una decisión.
    if ([11, 17, 22, 26].includes(numero)) return { m: null, r: numero === 26 ? 'aviso' : 'perfil' };
    if ([19, 29].includes(numero)) {
        // Rechazo sin respaldo contrario: las citas reales acreditan, no refutan, la capacidad.
        const r = numero === 19 ? 'React' : 'SQL';
        return { m: false, p: anterior.porcentaje, r, o: r, c: ['stack_tecnologico', r] };
    }
    if ([20, 21].includes(numero)) {
        const r = numero === 20 ? 'JavaScript' : 'Angular';
        return { m: true, p: anterior.porcentaje, r, o: r, c: ['stack_tecnologico', r] };
    }
    throw new Error(`No hay respuesta compacta para el caso ${numero}.`);
}

module.exports = { respuestaCompactaDeMuestra };
