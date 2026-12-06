'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({ obtenerOfertasPendientes: jest.fn(), actualizarEvaluacion: jest.fn() }));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({ crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn(), obtenerUltimoLote: jest.fn() }));

const servicio = require('../../src/servicios/servicio-evaluacion');
const proveedor = require('../../src/config/deepseek');
const ofertas = require('../../src/modelos/oferta');
const preferencias = require('../../src/modelos/preferencia');
const cache = require('../../src/modelos/evaluacion-cache');
const lotes = require('../../src/modelos/evaluacion-lote');

const REQUISITO_PROPIO = 'TypeScript es obligatorio';
const PERFIL = 'Uso TypeScript para desarrollo web.';
const RAZON = 'Afinidad técnica con TypeScript.';
const CUMPLIDO = { requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: REQUISITO_PROPIO, evidencia_perfil: PERFIL, explicacion: RAZON };

beforeEach(() => {
    jest.resetAllMocks();
    servicio._resetearEstadoInterno();
    preferencias.obtenerPreferencias.mockResolvedValue({ stack_tecnologico: ['TypeScript'], perfil_profesional: PERFIL, zonas_preferidas: [] });
    ofertas.actualizarEvaluacion.mockResolvedValue({ id: 13101 });
    cache.buscarCache.mockResolvedValue(null);
    lotes.crearLote.mockResolvedValue({ id: 131 });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({
        match: true, porcentaje: 60, razon: RAZON,
        explicacion: { cumplidos: [CUMPLIDO], no_cumplidos: [], por_confirmar: [], exclusiones: [] },
    }));
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

test.each([
    ['Java obligatorio sólo en cita Markdown', '> Java es obligatorio.', {}, null],
    ['encabezado obligatorio sólo en cita Markdown', '> Requisitos obligatorios:\nJava.', {}, null],
    ['obligación propia tras una cita Markdown', '> Java es deseable.\nJava es obligatorio.', {}, 'java es obligatorio'],
    ['Java obligatorio sólo entre comillas', '«Java es obligatorio».', {}, null],
    ['Java obligatorio entre comillas codificadas en HTML', '<p>&quot;Java es obligatorio.&quot;</p>', {}, null],
    ['marcador obligatorio entre comillas', 'Java "es obligatorio".', {}, null],
    ['tecnología ajena en un inciso', '<p>El manejo de <q>Java</q> es obligatorio.</p>', {}, null],
    ['marcador obligatorio en un inciso', '<p>Java <q>es obligatorio</q>.</p>', {}, null],
    ['tecnología y obligación a ambos lados de un inciso', '<p>Java <q>Enterprise Edition es deseable</q> es obligatorio.</p>', {}, 'java es obligatorio'],
    ['ejemplo de continuidad literal del aviso', '<p>Java <q>Enterprise Edition</q> es obligatorio.</p>', {}, 'java es obligatorio'],
    ['un inciso no une dos párrafos propios', '<p>Java</p><q>Enterprise Edition</q><p>es obligatorio.</p>', {}, null],
    ['un inciso no une dos secciones propias', '<section>Java</section><q>Enterprise Edition</q><section>es obligatorio.</section>', {}, null],
    ['una cita en bloque no une los extremos', 'Java <blockquote>Enterprise Edition</blockquote> es obligatorio.', {}, null],
    ['Java obligatorio en la misma línea de otra vacante', 'Para otra vacante: Java es obligatorio.', {}, null],
    ['mención ajena con coma no oculta el párrafo propio siguiente', 'Para otra vacante, Java es deseable.\nJava es obligatorio.', {}, 'java es obligatorio'],
    ['Java obligatorio en el bloque de otra vacante', '<h2>Para otra vacante</h2><ul><li>Java es obligatorio.</li></ul>', {}, null],
    ['encabezado ajeno no se hereda al volver al aviso', 'Para otra vacante:\nRequisitos obligatorios:\n- Java es obligatorio.\nPara esta vacante:\nJava.', {}, null],
    ['obligación propia al volver al aviso', 'Para otra vacante:\nJava es deseable.\nPara esta vacante: Java es obligatorio.', {}, 'para esta vacante: java es obligatorio'],
    ['cita en un campo crudo', '', { requirements: '> Java es obligatorio.' }, null],
    ['obligación propia sin formato', 'Java es obligatorio.', {}, 'java es obligatorio'],
    ['Codex v25: Java obligatorio y SQL deseable en la misma línea', '• Java es obligatorio • SQL es deseable', {}, 'java es obligatorio'],
    ['Codex v25: la segunda viñeta obliga Java', '• SQL es deseable • Java es obligatorio', {}, 'java es obligatorio'],
    ['Codex v25: viñetas equivalentes en líneas distintas', '• Java es obligatorio\n• SQL es deseable', {}, 'java es obligatorio'],
    ['Codex v25: Java deseable no hereda obligatoriedad de SQL', '• Java es deseable • SQL es obligatorio', {}, null],
    ['Codex v25: las viñetas de una cita no pertenecen a la vacante', '<q>• Java es obligatorio • SQL es deseable</q>', {}, null],
    ['Codex v25: viñeta Java condicional y vecina independiente', '• Java es obligatorio sólo si el puesto es de soporte • SQL es deseable. Esta vacante es para desarrollo web.', {}, null],
    ['Codex v25 recheck: viñeta interna no hereda sangría de párrafo', 'Esta vacante es para desarrollo web.\n  • SQL es obligatorio • Java es obligatorio\n  El requisito de Java aplica sólo para soporte.', {}, 'java es obligatorio'],
    ['Codex v25 recheck: referencia entre viñetas con la misma sangría', 'Esta vacante es para desarrollo web.\n  • Java es obligatorio • El requisito de Java aplica sólo para soporte.', {}, null],
    ['Codex v26: Java sí es obligatorio', 'Java sí es obligatorio.', {}, 'java si es obligatorio'],
    ['Recheck v27: Markdown no vuelve condicional el sí afirmativo', 'Java **sí** es obligatorio.', {}, 'java **si** es obligatorio'],
    ['Recheck v27: sí o sí antes de es obligatorio', 'Java sí o sí es obligatorio.', {}, 'java si o si es obligatorio'],
    ['Recheck v27: énfasis con primer si sin tilde y segundo descompuesto', 'Java si  o  si\u0301 es obligatorio.', {}, 'java si o si es obligatorio'],
    ['Recheck v27: el énfasis antepuesto a es no borra la condición de rol', 'Java sí o sí es obligatorio, sólo si el puesto es de soporte. Esta vacante es para desarrollo web.', {}, null],
    ['Codex v26: conocimientos en Java sí son obligatorios', 'Conocimientos en Java sí son obligatorios.', {}, 'conocimientos en java si son obligatorios'],
    ['Codex v26: afirmación con tilde descompuesta y mayúscula', 'JAVA SI\u0301 ES OBLIGATORIO.', {}, 'java si es obligatorio'],
    ['Codex v26: el afirmativo no elimina la condición pospuesta', 'Java sí es obligatorio si es para soporte. Esta vacante es para desarrollo web.', {}, null],
    ['Codex v26: si es para soporte sigue siendo una condición', 'Java es obligatorio si es para soporte. Esta vacante es para desarrollo web.', {}, null],
    ['Codex ronda 29: y para esta vacante recupera el alcance propio',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio y para esta vacante Java es obligatorio.', {},
        'para esta vacante java es obligatorio'],
    ['Codex ronda 29: pero para esta vacante ya recupera el alcance propio',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio pero para esta vacante Java es obligatorio.', {},
        'para esta vacante java es obligatorio'],
    ['Codex ronda 29: la conjunción no vuelve propia una obligación aún ajena',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio y Java es obligatorio.', {}, null],
    ['Codex ronda 29: el supuesto retorno dentro de una cita no es propio',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio y <q>para esta vacante Java es obligatorio</q>.', {}, null],
    ['Codex ronda 29: el supuesto retorno bajo condición no se independiza',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio sólo si el puesto es de soporte y para esta vacante Java es obligatorio.', {}, null],
    ['Codex ronda 29: una alternativa a Java tras el retorno conserva la opción',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio y para esta vacante Java o C# es obligatorio.', {}, null],
    ['Recheck ronda 30: o bien C# tras el regreso explícito evita el veto',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio y para esta vacante Java es obligatorio, o bien C#.', {}, null],
    ['Recheck ronda 30: cuando no permite cortar un supuesto regreso propio',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio cuando coinciden estos dos factores: el puesto es de soporte y para esta vacante Java es obligatorio.', {}, null],
    ['Recheck ronda 30: la alternativa aceptada explícitamente sigue siendo válida',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio y para esta vacante Java es obligatorio, o bien se acepta C# como alternativa.', {}, null],
    ['Recheck ronda 30: el regreso propio separado por coma no queda dentro del inciso',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio sin importar si el puesto es de soporte, y para esta vacante Java es obligatorio.', {},
        'para esta vacante java es obligatorio'],
    ['Recheck ronda 30: la obligación propia en todos los casos no hereda una condición ajena',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio si el puesto es de soporte, y para esta vacante Java es obligatorio en todos los casos.', {},
        'para esta vacante java es obligatorio en todos los casos'],
    ['Recheck ronda 30: una concesión propia no hereda la condición del equipo anterior',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio si Gamma presta soporte, y para esta vacante Java es obligatorio aunque Gamma no preste soporte.', {},
        'para esta vacante java es obligatorio'],
    ['Recheck ronda 30: una segunda condición enumerada sigue siendo del equipo anterior',
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, SQL es obligatorio si coinciden estos dos factores: el puesto es de soporte, y para esta vacante Java es obligatorio aunque cambie el proyecto.', {}, null],
    ['Codex v28: sin importar si expresa alcance incondicional', 'Java es obligatorio sin importar si el puesto es de soporte. Esta vacante es para desarrollo web.', {},
        'java es obligatorio sin importar si el puesto es de soporte'],
    ['Codex v28: sin importar si no borra una condición de rol independiente', 'Java es obligatorio sin importar si es remoto, sólo si el puesto es de soporte. Esta vacante es para desarrollo web.', {}, null],
    ['Codex v28: sin importar si conserva una alternativa a Java', 'Java o C# es obligatorio sin importar si el puesto es de soporte.', {}, null],
    ['Codex v28: condición independiente acreditada junto al alcance indiferente', 'Java es obligatorio sin importar si es remoto, sólo si el puesto es de soporte. Esta vacante es para soporte.', {},
        'java es obligatorio sin importar si es remoto, solo si el puesto es de soporte'],
    ['Codex v28: sólo alternativas Java conservan el veto sin importar el rol', 'Java o Spring Boot es obligatorio sin importar si el puesto es de soporte.', {},
        'java o spring boot es obligatorio sin importar si el puesto es de soporte'],
    ['Codex v28: sin importar si no convierte un deseable en obligación', 'Java es deseable sin importar si el puesto es de soporte.', {}, null],
    ['Recheck ronda 29: Java citado en la condición irrelevante de TypeScript', 'Se requiere TypeScript sin importar si se usa Java en los proyectos anteriores.', {}, null],
    ['Recheck ronda 29: Java del inciso no hereda la obligación de TypeScript', 'TypeScript es obligatorio sin importar si el puesto utiliza Java. Esta vacante es para desarrollo web.', {}, null],
    ['Recheck ronda 29: Java del inciso antepuesto no hereda la obligación de TypeScript', 'Sin importar si el puesto utiliza Java, TypeScript es obligatorio.', {}, null],
    ['Recheck ronda 29: la alternativa C# posterior al inciso evita el veto', 'Java es obligatorio sin importar si el puesto es de soporte, o bien C#.', {}, null],
    ['Recheck ronda 29: el inciso antepuesto no oculta la obligación propia', 'Sin importar si el puesto es de soporte, Java es obligatorio. Esta vacante es para desarrollo web.', {}, 'java es obligatorio'],
    ['Recheck ronda 29: inciso pospuesto conserva una condición anterior acreditada', 'Java es obligatorio sólo si el puesto es de soporte, sin importar si el puesto es remoto. Esta vacante es para soporte.', {},
        'java es obligatorio solo si el puesto es de soporte, sin importar si el puesto es remoto'],
    ['Codex v26: el afirmativo no elimina una alternativa a Java', 'Java sí es obligatorio, o bien C#.', {}, null],
    ['Codex v26: el afirmativo conserva el veto con alternativas sólo Java', 'Java sí es obligatorio, o bien Spring Boot.', {}, 'java si es obligatorio, o bien spring boot'],
    ['Codex v24: obligación enfática', 'Java es obligatorio sí o sí.', {}, 'java es obligatorio si o si'],
    ['Codex v24: requisito enfático', 'Se requiere Java sí o sí.', {}, 'se requiere java si o si'],
    ['Codex v24: énfasis no borra una condición real', 'Java es obligatorio sí o sí, sólo si el puesto es de soporte. Esta vacante es para desarrollo web.', {}, null],
    ['Codex v24: condición real acreditada con énfasis', 'Java es obligatorio sí o sí, sólo si el puesto es de soporte. Esta vacante es para soporte.', {}, 'java es obligatorio si o si, solo si el puesto es de soporte'],
    ['Codex v24 recheck: énfasis antes de una alternativa', 'Se requiere sí o sí experiencia en Java, o bien en C#.', {}, null],
    ['Codex v24 recheck: énfasis antes de una excepción', 'Java es obligatorio sí o sí, a menos que la persona tenga experiencia con C#.', {}, null],
    ['Codex v24 recheck 2: énfasis antes de Java obligatorio', 'Se requiere sí o sí Java.', {}, 'se requiere si o si java'],
    ['Codex v24 recheck 2: énfasis antes de alternativas sólo Java', 'Se requiere sí o sí experiencia en Java o Spring Boot.', {}, 'se requiere si o si experiencia en java o spring boot'],
    ['Codex v24 recheck 2: opción del mismo ecosistema con o bien', 'Se requiere sí o sí experiencia en Java, o bien en Spring Boot.', {}, 'se requiere si o si experiencia en java, o bien en spring boot'],
    ['Codex v24 recheck 2: énfasis pospuesto conserva opción con o bien', 'Java es obligatorio sí o sí, o bien C#.', {}, null],
    ['Codex v24 recheck 2: énfasis pospuesto conserva opción directa', 'Java es obligatorio sí o sí o C#.', {}, null],
    ['Codex v24 recheck 2: énfasis pospuesto con opciones sólo Java', 'Java es obligatorio sí o sí, o bien Spring Boot.', {}, 'java es obligatorio si o si, o bien spring boot'],
    ['Codex v24: énfasis dentro de cita ajena', '<q>Java es obligatorio sí o sí.</q>', {}, null],
    ['Codex v24: énfasis en JavaScript', 'Se requiere JavaScript sí o sí.', {}, null],
    ['mismo inciso entre comillas', 'Java "Enterprise Edition" es obligatorio.', {}, 'java es obligatorio'],
    ['inciso entre comillas tipográficas', 'Java «Enterprise Edition» es obligatorio.', {}, 'java es obligatorio'],
    ['las comillas no unen párrafos propios', '<p>Java</p>"Enterprise Edition"<p>es obligatorio.</p>', {}, null],
    ['equipo ajeno en el sufijo', 'La vacante corresponde al equipo Delta. Java es obligatorio sólo para el equipo Gamma.', {}, null],
    ['equipo vigente en el sufijo', 'La vacante corresponde al equipo Delta. Java es obligatorio sólo para el equipo Delta.', {}, 'java es obligatorio solo para el equipo delta'],
    ['equipo que no se declara', 'Java es obligatorio para el equipo Delta.', {}, null],
    ['equipo declarado sólo en una cita HTML', '<blockquote>La vacante corresponde al equipo Delta.</blockquote> Java es obligatorio para el equipo Delta.', {}, null],
    ['el equipo declarado en un inciso no acredita el alcance', 'La vacante corresponde al equipo <q>de infraestructura</q> Delta. Java es obligatorio para el equipo Delta.', {}, null],
    ['una cita no contradice el equipo vigente', '<p>La vacante corresponde al equipo Delta.</p><p>«La vacante corresponde al equipo Gamma.» Java es obligatorio para el equipo Delta.</p>', {}, 'java es obligatorio para el equipo delta'],
    ['equipo ajeno al inicio rige los predicados coordinados', 'La vacante corresponde al equipo Delta. Para el equipo Gamma, Rust es obligatorio y Java es obligatorio.', {}, null],
    ['equipo propio al inicio rige los predicados coordinados', 'La vacante corresponde al equipo Delta. Para el equipo Delta, Rust es obligatorio y Java es obligatorio.', {}, 'java es obligatorio'],
    ['encabezado del equipo ajeno', 'La vacante corresponde al equipo Delta.\nPara el equipo Gamma:\n- Java es obligatorio.', {}, null],
    ['encabezado del equipo vigente', 'La vacante corresponde al equipo Delta.\nPara el equipo Delta:\n- Java es obligatorio.', {}, 'java es obligatorio'],
    ['aviso propio para desarrollo web', 'Java es obligatorio sólo si el puesto es de soporte. Esta vacante es para desarrollo web.', {}, null],
    ['aviso propio para soporte', 'Java es obligatorio sólo si el puesto es de soporte. <p>Esta vacante es para soporte.</p>', {}, 'java es obligatorio solo si el puesto es de soporte'],
    ['equipo y rol acreditados en una obligación', 'La vacante corresponde al equipo Delta. Esta vacante es para soporte. Java es obligatorio sólo para el equipo Delta y sólo si el puesto es de soporte.', {}, 'java es obligatorio solo para el equipo delta y solo si el puesto es de soporte'],
    ['rol y equipo acreditados en orden inverso', 'La vacante corresponde al equipo Delta. Esta vacante es para soporte. Java es obligatorio sólo si el puesto es de soporte y sólo para el equipo Delta.', {}, 'java es obligatorio solo si el puesto es de soporte y solo para el equipo delta'],
    ['rol propio no suple un equipo ajeno', 'La vacante corresponde al equipo Delta. Esta vacante es para soporte. Java es obligatorio sólo si el puesto es de soporte y sólo para el equipo Gamma.', {}, null],
    ['equipo propio no suple un rol ajeno', 'La vacante corresponde al equipo Delta. Esta vacante es para desarrollo web. Java es obligatorio sólo para el equipo Delta y sólo si el puesto es de soporte.', {}, null],
    ['condición antepuesta no aplica a desarrollo', 'Si el puesto es de soporte, Java es obligatorio. Esta vacante es para desarrollo web.', {}, null],
    ['condición antepuesta sí aplica a soporte', 'Si el puesto es de soporte, Java es obligatorio. Esta vacante es para soporte.', {}, 'si el puesto es de soporte, java es obligatorio'],
    ['condición sin declaración de rol', 'Java es obligatorio sólo si el puesto es de soporte.', {}, null],
    ['declaración de soporte sólo citada', 'Java es obligatorio sólo si el puesto es de soporte. «Esta vacante es para soporte.»', {}, null],
    ['una cita no contradice el rol vigente', '«Esta vacante es para desarrollo web.» Esta vacante es para soporte. Java es obligatorio sólo si el puesto es de soporte.', {}, 'java es obligatorio solo si el puesto es de soporte'],
    ['la condición no toma prestado un rol de otro campo', 'Java es obligatorio sólo si el puesto es de soporte.', { requirements: 'Esta vacante es para soporte.' }, null],
    ['una condición no acredita que Java sea un requisito', 'Java sólo si el puesto es de soporte. Esta vacante es para soporte.', {}, null],
    ['un rol distinto no descarta por sí solo una excepción', 'Java es obligatorio salvo para desarrollo web. Esta vacante es para soporte.', {}, null],
    ['excepción descartada explícitamente', 'Java es obligatorio salvo para desarrollo web. Esta vacante es para soporte y no para desarrollo web.', {}, 'java es obligatorio salvo para desarrollo web'],
    ['Java de uso interno no hereda una obligación de SQL', 'El equipo usa Java en tareas internas y SQL es obligatorio.', {}, null],
    ['Java de uso interno no hereda una obligación de C#', 'El equipo usa Java en tareas internas y C# es obligatorio para el equipo Delta. La vacante corresponde al equipo Delta.', {}, null],
    ['restricción de SQL no limita la obligación propia de Java', 'Java es obligatorio y SQL es obligatorio sólo para el equipo Gamma. La vacante corresponde al equipo Delta.', {}, 'java es obligatorio'],
    ['una declaración de rol coordinada no vuelve obligatorio el uso interno', 'El equipo usa Java y este puesto es para soporte.', {}, null],
    ['la restricción con contraste tampoco aplica a desarrollo web', 'Java es obligatorio aunque sólo si el puesto es de soporte. Esta vacante es para desarrollo web.', {}, null],
    ['la condición rige sobre toda la lista, sin rol acreditado', 'Se requiere Java y Hibernate sólo si el puesto es de soporte.', {}, null],
    ['la condición rige sobre toda la lista, con rol acreditado', 'Se requiere Java y Hibernate sólo si el puesto es de soporte. Esta vacante es para soporte.', {}, 'se requiere java y hibernate solo si el puesto es de soporte'],
    ['equipo y rol antepuestos: el rol ajeno no se pierde', 'La vacante corresponde al equipo Delta. Esta vacante es para desarrollo web. Para el equipo Delta, sólo si el puesto es de soporte, Java es obligatorio.', {}, null],
    ['rol y equipo antepuestos: el equipo ajeno no se pierde', 'La vacante corresponde al equipo Delta. Esta vacante es para soporte. Sólo si el puesto es de soporte, para el equipo Gamma, Java es obligatorio.', {}, null],
    ['el obligatorio antepuesto de C++ no se presta al uso interno de Java', 'El equipo usa Java en tareas internas y es obligatorio el manejo de C++.', {}, null],
    ['el obligatorio de C# no se presta al uso interno de Java en orden inverso', 'C# es obligatorio y el equipo usa Java en tareas internas.', {}, null],
    ['equipo ajeno contiguo del mismo requisito', 'La vacante corresponde al equipo Delta. Java es obligatorio. El requisito de Java aplica sólo para el equipo Gamma.', {}, null],
    ['equipo vigente contiguo del mismo requisito', 'Java es obligatorio. El requisito de Java aplica sólo para el equipo Delta. La vacante corresponde al equipo Delta.', {}, 'java es obligatorio'],
    ['equipo ajeno contiguo antes de la obligación', 'La vacante corresponde al equipo Delta. El requisito de Java aplica sólo para el equipo Gamma. Java es obligatorio.', {}, null],
    ['rol ajeno contiguo del mismo requisito', 'Java es obligatorio. El requisito de Java rige sólo si el puesto es de soporte. Esta vacante es para desarrollo web.', {}, null],
    ['rol vigente contiguo del mismo requisito', 'Java es obligatorio. El requisito de Java rige sólo si el puesto es de soporte. Esta vacante es para soporte.', {}, 'java es obligatorio'],
    ['ambos alcances rigen en la continuación', 'La vacante corresponde al equipo Delta. Esta vacante es para soporte. Java es obligatorio. El requisito de Java rige sólo si el puesto es de soporte y sólo para el equipo Gamma.', {}, null],
    ['equipo y rol en el hermano siguiente de una lista HTML', '<p>La vacante corresponde al equipo Delta. Esta vacante es para desarrollo web.</p><ul>\n<li><p>Java es obligatorio.</p></li>\n<li><p>El requisito de Java rige sólo para el equipo Delta y sólo si el puesto es de soporte.</p></li></ul>', {}, null],
    ['rol y equipo en el hermano anterior de una lista HTML', '<p>La vacante corresponde al equipo Delta. Esta vacante es para soporte.</p><ul><li>El requisito de Java rige sólo si el puesto es de soporte y sólo para el equipo Gamma.</li><li>Java es obligatorio.</li></ul>', {}, null],
    ['dos alcances acreditados en ítems hermanos', 'La vacante corresponde al equipo Delta. Esta vacante es para soporte.\n- Java es obligatorio\n- El requisito de Java rige sólo si el puesto es de soporte y sólo para el equipo Delta', {}, 'java es obligatorio'],
    ['continuación de otro rol en hermano Markdown', 'Esta vacante es para desarrollo web.\n1. **Java es obligatorio**\n2. **El requisito de Java rige sólo para soporte**', {}, null],
    ['la continuación de otro requisito no alcanza a Java', 'Java es obligatorio. El requisito de Hibernate aplica sólo para soporte. Esta vacante es para desarrollo web.', {}, 'java es obligatorio'],
    ['la continuación no cruza un predicado intermedio', 'Java es obligatorio. C es obligatorio. El requisito de Java aplica sólo para soporte. Esta vacante es para desarrollo web.', {}, 'java es obligatorio'],
    ['la continuación de C no limita Java', 'Java es obligatorio. El requisito de C aplica sólo para soporte. Esta vacante es para desarrollo web.', {}, 'java es obligatorio'],
    ['la continuación de C# no limita Java', 'Java es obligatorio. El requisito de C# aplica sólo para soporte. Esta vacante es para desarrollo web.', {}, 'java es obligatorio'],
    ['la continuación de C++ no limita Java', 'Java es obligatorio. El requisito de C++ aplica sólo para soporte. Esta vacante es para desarrollo web.', {}, 'java es obligatorio'],
    ['una referencia textual no es por sí sola una obligación', 'El requisito de Java aplica sólo para soporte. Esta vacante es para soporte.', {}, null],
    ['una continuación citada no limita Java', 'Java es obligatorio. <q>El requisito de Java aplica sólo para soporte.</q> Esta vacante es para desarrollo web.', {}, 'java es obligatorio'],
    ['una continuación propia no cruza una cita Markdown', 'Java es obligatorio.\n> Este es un ejemplo ajeno.\nEl requisito de Java aplica sólo para soporte.\nEsta vacante es para desarrollo web.', {}, 'java es obligatorio'],
    ['ni el regreso a la vacante vuelve contiguo un requisito ajeno', 'Java es obligatorio.\nPara otra vacante:\nC++ es obligatorio.\nPara esta vacante:\nEl requisito de Java rige sólo para soporte.\nEsta vacante es para desarrollo web.', {}, 'java es obligatorio'],
    ['la continuación no cruza párrafos de prosa', '<p>Java es obligatorio.</p><p>El requisito de Java aplica sólo para soporte.</p><p>Esta vacante es para desarrollo web.</p>', {}, 'java es obligatorio'],
    ['la continuación no cruza listas HTML', '<ul><li>Java es obligatorio.</li></ul><ul><li>El requisito de Java aplica sólo para soporte.</li></ul><p>Esta vacante es para desarrollo web.</p>', {}, 'java es obligatorio'],
    ['la continuación no baja a una sublista Markdown', 'Esta vacante es para desarrollo web.\n- Java es obligatorio\n  - El requisito de Java aplica sólo para soporte', {}, 'java es obligatorio'],
    ['la continuación no salta a otro campo', 'Java es obligatorio.', { requirements: 'El requisito de Java aplica sólo para soporte. Esta vacante es para desarrollo web.' }, 'java es obligatorio'],
    ['una pausa no separa el sujeto Java de su propia obligación', 'Java, es obligatorio.', {}, 'java, es obligatorio'],
    ['una continuación no se arrastra a la segunda obligación independiente', 'La vacante corresponde al equipo Delta. Java es obligatorio sólo para el equipo Gamma. El requisito de Java aplica sólo para soporte. Java es obligatorio. Esta vacante es para desarrollo web.', {}, 'java es obligatorio'],
    ['una continuación de Hibernate no invalida el Java obligatorio de la lista', 'Java y Hibernate son obligatorios. El requisito de Hibernate aplica sólo para soporte. Esta vacante es para desarrollo web.', {}, 'java y hibernate son obligatorios'],
    ['la coma no separa el equipo y el rol aplicables al mismo predicado', 'La vacante corresponde al equipo Delta. Esta vacante es para soporte. Java es obligatorio sólo para el equipo Delta, y sólo si el puesto es de soporte.', {}, 'java es obligatorio solo para el equipo delta, y solo si el puesto es de soporte'],
    ['la referencia al requisito no declara una obligación, aun con equipo propio al inicio', 'La vacante corresponde al equipo Delta. Esta vacante es para soporte. Para el equipo Delta, el requisito de Java rige sólo para soporte.', {}, null],
    ['una continuación explícita del equipo vigente conserva el alcance local', 'La vacante corresponde al equipo Delta. Esta vacante es para desarrollo web. Java es obligatorio. Para el equipo Delta, el requisito de Java aplica sólo para soporte.', {}, null],
    ['una continuación explícita de otro equipo no limita Java', 'La vacante corresponde al equipo Delta. Esta vacante es para desarrollo web. Java es obligatorio. Para el equipo Gamma, el requisito de Java aplica sólo para soporte.', {}, 'java es obligatorio'],
])('%s', async (_caso, texto, datos_crudos, evidencia) => {
    const oferta = {
        id: 13101, titulo: 'Desarrollo web', modalidad: 'remoto', descripcion_completitud: 'parcial',
        descripcion: `${REQUISITO_PROPIO}.\n${texto}`, datos_crudos,
    };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);

    const resumen = await servicio.evaluarOfertasPendientes();
    const veto = Boolean(evidencia);
    const estado = veto ? 'rechazada' : 'aprobada';
    const razon = veto ? `La oferta requiere Java como tecnología principal o excluyente. Evidencia: «${evidencia}».` : RAZON;
    const esperados = { aprobadas: veto ? 0 : 1, rechazadas: veto ? 1 : 0, errores: 0, evaluadas: 1, procesadas: 1, pendientes: 0, por_confirmar: 0, porcentaje: 100 };
    expect(resumen).toMatchObject({ ...esperados, total: 1, estado: 'completado', mensaje_error: null });
    expect(resumen.detalle).toEqual([{ id: oferta.id, titulo: oferta.titulo, estado, razon, error: false }]);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(0, 5)).toEqual([oferta.id, estado, razon, veto ? 10 : 60, null]);
    expect(guardada[7].por_confirmar).toEqual([]);
    expect(guardada[7].exclusiones).toEqual(veto ? [expect.objectContaining({
        requisito: 'Tecnología no permitida: Java', tipo: 'obligatorio', evidencia_oferta: evidencia,
    })] : []);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(veto ? 0 : 1);
    expect(cache.buscarCache).toHaveBeenCalledTimes(veto ? 0 : 1);
    expect(cache.guardarCache).toHaveBeenCalledTimes(veto ? 0 : 1);
    expect(lotes.actualizarProgreso).toHaveBeenLastCalledWith(131, expect.objectContaining(esperados));
    expect(lotes.finalizarLote).toHaveBeenLastCalledWith(131, 'completado');
    expect(console.error).not.toHaveBeenCalled();
});

const JAVA_CON_AMBITOS = 'Java es obligatorio sólo para el equipo Delta y sólo si el puesto es de soporte';
const EQUIPO_DELTA = 'La vacante corresponde al equipo Delta';
const ROL_SOPORTE = 'Esta vacante es para soporte';

describe.each([
    ['rol', EQUIPO_DELTA, ROL_SOPORTE, 'Esta vacante es para desarrollo web', 'Esta vacante es para <q>otro rol.</q> soporte'],
    ['equipo', ROL_SOPORTE, EQUIPO_DELTA, 'La vacante corresponde al equipo Gamma', 'La vacante corresponde al equipo <q>de infraestructura.</q> Delta'],
])('S14: procedencia del %s', (_ambito, otroAmbito, vigente, ajeno, inciso) => {
    test.each([
        ['propio en el mismo párrafo', `<p><q>${ajeno}.</q> ${vigente}.</p>`, true],
        ['propio en el mismo párrafo sin punto en la cita', `<p><q>${ajeno}</q> ${vigente}.</p>`, true],
        ['propio en el párrafo siguiente', `<p><q>${ajeno}.</q></p><p>${vigente}.</p>`, true],
        ['sólo citado', `<p><q>${vigente}.</q></p>`, false],
        ['inciso dentro del ámbito no lo acredita', `<p>${inciso}.</p>`, false],
    ])('%s', (_caso, texto, veto) => comprobarRutasJava(`${JAVA_CON_AMBITOS}. ${otroAmbito}. ${texto}`,
        veto ? 'java es obligatorio solo para el equipo delta y solo si el puesto es de soporte' : null));
});

test.each([
    ['conserva el predicado propio a ambos lados del inciso', 'Java <q>Enterprise Edition.</q> es obligatorio.', 'java es obligatorio'],
    ['no incorpora Java desde una cita', '<p><q>Java</q> TypeScript es obligatorio.</p>', null],
    ['no incorpora la obligación desde un inciso', 'Java <q>es obligatorio.</q>.', null],
    ['no arrastra una restricción de Java a través de una cita',
        'Java es obligatorio. <q>Ejemplo ajeno.</q> El requisito de Java aplica sólo para soporte. Esta vacante es para desarrollo web.', 'java es obligatorio'],
])('S14: %s', (_caso, texto, evidencia) => comprobarRutasJava(texto, evidencia));

test.each([
    ['encabezado ajeno después de una cita', EQUIPO_DELTA,
        '<p><q>Consultar la ficha histórica.</q> Para otra vacante:</p><p><q>Consultar la ficha histórica.</q> Esta vacante es para soporte.</p>'],
    ['rol con alternativa después de un salto', EQUIPO_DELTA,
        '<p><q>Consultar la ficha histórica.</q> Esta vacante es para soporte<br>o para desarrollo web, según el proyecto.</p>'],
    ['equipo con alternativa después de un salto', ROL_SOPORTE,
        '<p><q>Consultar la ficha histórica.</q> La vacante corresponde al equipo Delta<br>o Gamma, según disponibilidad.</p>'],
    ['rol con alternativa después de LF y salto', EQUIPO_DELTA,
        '<p><q>Consultar la ficha histórica.</q> Esta vacante es para soporte\n<br />o para desarrollo web, según el proyecto.</p>'],
    ['equipo con alternativa después de CRLF y salto', ROL_SOPORTE,
        '<p><q>Consultar la ficha histórica.</q> La vacante corresponde al equipo Delta\r\n<br/>o Gamma, según disponibilidad.</p>'],
    ['rol usado como pregunta', EQUIPO_DELTA,
        '<p><q>Consultar la ficha histórica.</q> Esta vacante es para soporte?</p>'],
])('S14: no acredita %s', (_caso, otroAmbito, texto) =>
    comprobarRutasJava(`${JAVA_CON_AMBITOS}. ${otroAmbito}. ${texto}`, null));

test.each([
    'El requisito de Java rige solo para soporte. <q>Consultar la ficha histórica.</q> Java es obligatorio.',
    '<ul><li>El requisito de Java rige solo para soporte.</li><li><q>Consultar la ficha histórica.</q> Java es obligatorio.</li></ul>',
])('S14: no enlaza una referencia anterior a través de la cita: %s', texto =>
    comprobarRutasJava(`${texto} Esta vacante es para desarrollo web.`, 'java es obligatorio'));

test.each([
    ['sin espacio', 'Requisitos:\n•Java\n•SQL', 'java'],
    ['con espacio', 'Requisitos:\n• Java\n• SQL', 'java'],
    ['de JavaScript', 'Requisitos:\n•JavaScript\n•SQL', null],
    ['en sección ajena', 'Para otra vacante:\nRequisitos:\n•Java\n•SQL', null],
    ['con continuación propia de rol', '•Java es obligatorio.\n El requisito de Java rige sólo para soporte.\nEsta vacante es para desarrollo web.', null],
    ['separada de una referencia por una línea en blanco', '•Java es obligatorio.\n\n El requisito de Java rige sólo para soporte.\nEsta vacante es para desarrollo web.', 'java es obligatorio'],
])('Codex v19: interpreta la viñeta %s en su propio ámbito', (_caso, texto, evidencia) =>
    comprobarRutasJava(texto, evidencia));

test.each([
    ['sin espacio para desarrollo', '•Java', 'desarrollo web', null],
    ['con espacio para desarrollo', '• Java', 'desarrollo web', null],
    ['sin espacio para soporte', '•Java', 'soporte', 'java obligatorio'],
    ['con espacio para soporte', '• Java', 'soporte', 'java obligatorio'],
])('Work v21: continúa la viñeta HTML %s', (_caso, vineta, rol, evidencia) => comprobarRutasJava(
    `<p>${vineta} obligatorio.<br>  El requisito de Java aplica sólo si el puesto es de soporte.</p><p>Esta vacante es para ${rol}.</p>`, evidencia));

test.each([
    ['doble salto', '<p>•Java obligatorio.<br><br>  El requisito de Java aplica sólo si el puesto es de soporte.</p>'],
    ['otro párrafo', '<p>•Java obligatorio.</p><p>  El requisito de Java aplica sólo si el puesto es de soporte.</p>'],
    ['cita inmediata', '<p>•Java obligatorio.<br>  <q>El requisito de Java aplica sólo si el puesto es de soporte.</q></p>'],
])('Work v21: la continuación HTML no cruza %s', (_caso, texto) =>
    comprobarRutasJava(`${texto}<p>Esta vacante es para desarrollo web.</p>`, 'java obligatorio'));

// Aprobación efectivamente escrita con el worker v28 y proveedor/caché simulados.
const aprobacionJavaV28 = require('../fixtures/cache-v28-java-sin-importar.json');
test('Codex v28: el veto no lee la aprobación previa bajo la clave histórica v28', () => comprobarRutasJava(
    aprobacionJavaV28.texto, 'java es obligatorio sin importar si el puesto es de soporte', aprobacionJavaV28.cache));

async function comprobarRutasJava(texto, evidencia, filaPrevia) {
    const oferta = { id: 13101, titulo: 'Desarrollo web', modalidad: 'remoto', descripcion_completitud: 'parcial',
        descripcion: `${REQUISITO_PROPIO}.\n${texto}`, datos_crudos: {} };
    const veto = Boolean(evidencia);
    const estado = veto ? 'rechazada' : 'aprobada';
    const afinidad = veto ? 10 : 60;
    const razon = veto ? `La oferta requiere Java como tecnología principal o excluyente. Evidencia: «${evidencia}».` : RAZON;
    const exclusion = { requisito: 'Tecnología no permitida: Java', tipo: 'obligatorio', evidencia_oferta: evidencia,
        evidencia_perfil: 'Perfil excluye explícitamente posiciones con Java',
        explicacion: 'Se activó la regla de exclusión estricta: el perfil no acepta tecnologías del ecosistema Java.' };
    const desglose = { cumplidos: veto ? [] : [CUMPLIDO], no_cumplidos: veto ? [exclusion] : [],
        por_confirmar: [], exclusiones: veto ? [exclusion] : [] };
    const claveHistorica = filaPrevia && JSON.stringify(filaPrevia.slice(0, 3));
    const registros = new Map(filaPrevia ? [[claveHistorica, structuredClone(filaPrevia[3])]] : []);
    cache.buscarCache.mockImplementation(async (...clave) => structuredClone(registros.get(JSON.stringify(clave))));
    cache.guardarCache.mockImplementation(async (hash, firma, modelo, valor) => {
        registros.set(JSON.stringify([hash, firma, modelo]), structuredClone(valor));
    });

    const intentos = [];
    const esperados = [];
    for (const ruta of ['nueva', 'selección', 'caché', 'reset']) {
        jest.clearAllMocks();
        const entrada = ruta === 'reset' ? { ...oferta, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' } : oferta;
        ofertas.obtenerOfertasPendientes.mockResolvedValue([entrada]);
        const resumen = await servicio.evaluarOfertasPendientes(ruta === 'selección' ? [entrada] : undefined);
        const clave = [...registros.keys()].find(llave => llave !== claveHistorica);
        if (filaPrevia) expect(registros.get(claveHistorica)).toEqual(filaPrevia[3]);
        const [guardada] = ofertas.actualizarEvaluacion.mock.calls;
        const contadores = { aprobadas: Number(!veto), rechazadas: Number(veto), errores: 0, evaluadas: 1, procesadas: 1,
            pendientes: 0, por_confirmar: 0, porcentaje: 100 };
        intentos.push({ ruta, resumen, persistidas: ofertas.actualizarEvaluacion.mock.calls.length,
            fila: guardada?.slice(0, 5), desglose: guardada?.[7], proveedor: proveedor.consultarDeepSeek.mock.calls.length,
            lecturas: cache.buscarCache.mock.calls, escrituras: cache.guardarCache.mock.calls.length,
            filaCache: clave && registros.get(clave), filasCache: registros.size, errores: console.error.mock.calls });
        const forzada = ruta === 'selección' || ruta === 'reset';
        esperados.push({ ruta, resumen: expect.objectContaining({ ...contadores, total: 1, estado: 'completado', mensaje_error: null,
            detalle: [{ id: oferta.id, titulo: oferta.titulo, estado, razon, error: false }] }),
        persistidas: 1, fila: [oferta.id, estado, razon, afinidad, null], desglose: expect.objectContaining(desglose),
        proveedor: Number(!veto && ruta !== 'caché'),
        lecturas: veto || forzada ? [] : [ruta === 'caché' && clave ? JSON.parse(clave) : [expect.any(String), expect.any(String), expect.any(String)]],
        escrituras: Number(forzada || (!veto && ruta === 'nueva')),
        filaCache: veto && ruta === 'nueva' ? undefined : expect.objectContaining({ match: !veto, porcentaje: afinidad, razon,
            explicacion: expect.objectContaining(desglose) }), filasCache: Number(Boolean(filaPrevia)) + Number(!veto || ruta !== 'nueva'), errores: [] });
    }
    expect(intentos).toEqual(esperados);
}
