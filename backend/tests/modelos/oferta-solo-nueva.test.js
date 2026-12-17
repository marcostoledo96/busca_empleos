// Pruebas unitarias de inserción estricta solo-nuevas para la tanda acotada (#170).
// Verifico que ningún duplicado (por identidad, URL canónica o URL cruda) dispare UPDATE
// y que el ingreso en modo soloNuevas respete el tope de 5 altas y devuelva IDs exactos.

jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));

const pool = require('../../src/config/base-datos');
const modeloOferta = require('../../src/modelos/oferta');
const { guardarLoteOfertasAislado } = require('../../src/servicios/servicio-ingreso-ofertas');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('Issue #170 — modeloOferta.crearOfertaSoloNueva()', () => {
    const ofertaBase = {
        titulo: 'Desarrollador Junior TypeScript',
        empresa: 'Empresa Sintética',
        ubicacion: 'Remote',
        modalidad: 'remoto',
        descripcion: 'Buscamos perfil trainee o junior con TypeScript y Node.js.',
        url: 'https://jooble.org/desc/123456?utm_source=demo',
        plataforma: 'jooble',
        nivel_requerido: 'junior',
        datos_crudos: { id: '123456' },
    };

    test('ejecuta INSERT ... WHERE NOT EXISTS ... ON CONFLICT DO NOTHING RETURNING * sin ningún UPDATE', async () => {
        pool.query.mockResolvedValueOnce({
            rows: [{ id: 501, titulo: ofertaBase.titulo, url: 'https://jooble.org/desc/123456', plataforma: 'jooble', estado_evaluacion: 'pendiente' }],
        });

        const resultado = await modeloOferta.crearOfertaSoloNueva(ofertaBase);

        expect(pool.query).toHaveBeenCalledTimes(1);
        const [sql, params] = pool.query.mock.calls[0];
        expect(sql).toMatch(/INSERT INTO ofertas/i);
        expect(sql).toMatch(/WHERE NOT EXISTS/i);
        expect(sql).toMatch(/ON CONFLICT DO NOTHING/i);
        expect(sql).toMatch(/RETURNING \*/i);
        expect(sql).not.toMatch(/\bDO\s+UPDATE\b/i);
        expect(sql).not.toMatch(/\bUPDATE\s+ofertas\b/i);
        expect(params).toContain(ofertaBase.url);
        expect(resultado).toMatchObject({
            id: 501,
            es_nueva: true,
            fue_actualizada: false,
            es_reaparicion: false,
            resultado_persistencia: 'insertada',
        });
    });

    test('omite sin actualizar ni reconciliar cuando ya existe por identidad o URL (0 filas en RETURNING)', async () => {
        pool.query.mockResolvedValueOnce({ rows: [] });

        const resultado = await modeloOferta.crearOfertaSoloNueva(ofertaBase);

        expect(pool.query).toHaveBeenCalledTimes(1);
        expect(resultado).toEqual({
            es_nueva: false,
            fue_actualizada: false,
            es_reaparicion: false,
            resultado_persistencia: 'omitida_duplicada',
        });
    });

    test('aplica statement_timeout transaccional en PostgreSQL cuando recibe timeoutMs y hace ROLLBACK en fallo (W4)', async () => {
        const clienteQuery = jest.fn()
            .mockResolvedValueOnce({ rows: [] }) // BEGIN
            .mockResolvedValueOnce({ rows: [{ set_config: '15000ms' }] }) // set_config
            .mockResolvedValueOnce({ rows: [{ id: 502, titulo: ofertaBase.titulo, url: 'https://jooble.org/desc/123456' }] }) // INSERT
            .mockResolvedValueOnce({ rows: [] }); // COMMIT
        const release = jest.fn();
        pool.connect = jest.fn().mockResolvedValueOnce({ query: clienteQuery, release });

        const espiaAhora = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
        try {
            const ok = await modeloOferta.crearOfertaSoloNueva(ofertaBase, { timeoutMs: 15000 });
            expect(ok.id).toBe(502);
            expect(clienteQuery.mock.calls[0][0]).toBe('BEGIN');
            expect(clienteQuery.mock.calls[1]).toEqual(["SELECT set_config('statement_timeout', $1, true)", ['15000ms']]);
            expect(clienteQuery.mock.calls[2][0]).toMatch(/INSERT INTO ofertas/i);
            expect(clienteQuery.mock.calls[3][0]).toBe('COMMIT');
            expect(release).toHaveBeenCalledTimes(1);

            const clienteErrorQuery = jest.fn()
                .mockResolvedValueOnce({ rows: [] }) // BEGIN
                .mockResolvedValueOnce({ rows: [{ set_config: '500ms' }] }) // set_config
                .mockRejectedValueOnce(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }))
                .mockResolvedValueOnce({ rows: [] }); // ROLLBACK
            const releaseErr = jest.fn();
            pool.connect.mockResolvedValueOnce({ query: clienteErrorQuery, release: releaseErr });

            await expect(modeloOferta.crearOfertaSoloNueva(ofertaBase, { timeoutMs: 500 })).rejects.toMatchObject({ code: '57014' });
            expect(clienteErrorQuery.mock.calls[3][0]).toBe('ROLLBACK');
            expect(releaseErr).toHaveBeenCalledTimes(1);

            // Caso W4: si el plazo vence esperando pool.connect() o durante BEGIN, abandona sin emitir INSERT y descuenta esperas previas.
            let restanteMock = 4000;
            const clienteDescontadoQuery = jest.fn(async (sql) => {
                if (sql === 'BEGIN') {
                    restanteMock = 1200; // Descontó 2800 ms entre connect/BEGIN
                    return { rows: [] };
                }
                if (/set_config/i.test(sql)) return { rows: [{ set_config: '1200ms' }] };
                if (/INSERT INTO ofertas/i.test(sql)) return { rows: [{ id: 503, titulo: ofertaBase.titulo, url: 'https://jooble.org/desc/123456' }] };
                return { rows: [] };
            });
            const releaseDesc = jest.fn();
            pool.connect.mockResolvedValueOnce({ query: clienteDescontadoQuery, release: releaseDesc });
            const okDesc = await modeloOferta.crearOfertaSoloNueva(ofertaBase, {
                timeoutMs: 15000,
                obtenerTiempoRestanteMs: () => restanteMock,
            });
            expect(okDesc.id).toBe(503);
            expect(clienteDescontadoQuery.mock.calls[1]).toEqual(["SELECT set_config('statement_timeout', $1, true)", ['1200ms']]);
            expect(releaseDesc).toHaveBeenCalledTimes(1);

            // Conexión demorada que entrega cliente cuando el plazo global ya venció -> 0 BEGIN, 0 INSERT, release ejecutado.
            let restanteVencido = 100;
            const clienteTardioQuery = jest.fn();
            const releaseTardio = jest.fn();
            pool.connect.mockImplementationOnce(async () => {
                restanteVencido = 0;
                return { query: clienteTardioQuery, release: releaseTardio };
            });
            await expect(modeloOferta.crearOfertaSoloNueva(ofertaBase, {
                timeoutMs: 15000,
                obtenerTiempoRestanteMs: () => restanteVencido,
            })).rejects.toMatchObject({ codigo: 'TIEMPO_TANDA_AGOTADO', antesDeInsert: true });
            expect(clienteTardioQuery).not.toHaveBeenCalled();
            expect(releaseTardio).toHaveBeenCalledTimes(1);

            // Plazo vence durante BEGIN -> ROLLBACK + release, 0 INSERT.
            let restanteEnBegin = 100;
            const clienteBeginQuery = jest.fn(async (sql) => {
                if (sql === 'BEGIN') {
                    restanteEnBegin = 0;
                    return { rows: [] };
                }
                if (sql === 'ROLLBACK') return { rows: [] };
                throw new Error(`No debe ejecutar ${sql} tras vencer en BEGIN`);
            });
            const releaseBegin = jest.fn();
            pool.connect.mockResolvedValueOnce({ query: clienteBeginQuery, release: releaseBegin });
            await expect(modeloOferta.crearOfertaSoloNueva(ofertaBase, {
                timeoutMs: 15000,
                obtenerTiempoRestanteMs: () => restanteEnBegin,
            })).rejects.toMatchObject({ codigo: 'TIEMPO_TANDA_AGOTADO', antesDeInsert: true });
            expect(clienteBeginQuery.mock.calls.map(c => c[0])).toEqual(['BEGIN', 'ROLLBACK']);
            expect(releaseBegin).toHaveBeenCalledTimes(1);

            // Vence sólo el plazo individual (15 001 ms) con 584 999 ms globales disponibles -> TIMEOUT_ESCRITURA_INDIVIDUAL (no global), 0 INSERT.
            let indivRestante = 50;
            const clienteIndivQuery = jest.fn();
            const releaseIndiv = jest.fn();
            pool.connect.mockImplementationOnce(async () => {
                indivRestante = -1;
                return { query: clienteIndivQuery, release: releaseIndiv };
            });
            await expect(modeloOferta.crearOfertaSoloNueva(ofertaBase, {
                timeoutMs: 15000,
                obtenerTiempoRestanteGlobalMs: () => 584_999,
                obtenerTiempoRestanteIndividualMs: () => indivRestante,
            })).rejects.toMatchObject({ codigo: 'TIMEOUT_ESCRITURA_INDIVIDUAL', esLimiteGlobal: false, antesDeInsert: true });
            expect(clienteIndivQuery).not.toHaveBeenCalled();
            expect(releaseIndiv).toHaveBeenCalledTimes(1);
        } finally {
            espiaAhora.mockRestore();
            delete pool.connect;
        }
    });
});

describe('Issue #170 — guardarLoteOfertasAislado() en modo soloNuevas', () => {
    test('usa solo crearOfertaSoloNueva, omite duplicados y corta al llegar a maxNuevas=5', async () => {
        const modelo = {
            crearOferta: jest.fn(() => { throw new Error('No debe llamar a crearOferta en modo soloNuevas'); }),
            crearOfertaSoloNueva: jest.fn()
                .mockResolvedValueOnce({ es_nueva: false, fue_actualizada: false, es_reaparicion: false, resultado_persistencia: 'omitida_duplicada' })
                .mockResolvedValueOnce({ id: 201, titulo: 'N1', es_nueva: true, resultado_persistencia: 'insertada' })
                .mockResolvedValueOnce({ id: 202, titulo: 'N2', es_nueva: true, resultado_persistencia: 'insertada' })
                .mockResolvedValueOnce({ es_nueva: false, fue_actualizada: false, es_reaparicion: false, resultado_persistencia: 'omitida_duplicada' })
                .mockResolvedValueOnce({ id: 203, titulo: 'N3', es_nueva: true, resultado_persistencia: 'insertada' })
                .mockResolvedValueOnce({ id: 204, titulo: 'N4', es_nueva: true, resultado_persistencia: 'insertada' })
                .mockResolvedValueOnce({ id: 205, titulo: 'N5', es_nueva: true, resultado_persistencia: 'insertada' })
                .mockResolvedValueOnce({ id: 206, titulo: 'N6', es_nueva: true, resultado_persistencia: 'insertada' }),
        };

        const lote = Array.from({ length: 8 }, (_, i) => ({ titulo: `Oferta ${i + 1}`, url: `https://example.invalid/${i + 1}` }));
        const resultado = await guardarLoteOfertasAislado(lote, modelo, { soloNuevas: true, maxNuevas: 5 });

        expect(modelo.crearOferta).not.toHaveBeenCalled();
        expect(modelo.crearOfertaSoloNueva).toHaveBeenCalledTimes(7);
        expect(resultado.guardadas).toBe(5);
        expect(resultado.actualizadas).toBe(0);
        expect(resultado.reapariciones).toBe(0);
        expect(resultado.duplicadas).toBe(2);
        expect(resultado.omitidasPorTope).toBe(1);
        expect(resultado.errores).toBe(0);
        expect(resultado.idsInsertados).toEqual([201, 202, 203, 204, 205]);
        expect(resultado.ofertasInsertadas.map(o => o.id)).toEqual([201, 202, 203, 204, 205]);
    });

    test('falla cerrado si el modelo no expone crearOfertaSoloNueva en modo soloNuevas', async () => {
        await expect(
            guardarLoteOfertasAislado([{ titulo: 'A', url: 'https://example.invalid/a' }], { crearOferta: jest.fn() }, { soloNuevas: true, maxNuevas: 5 })
        ).rejects.toThrow(/soloNuevas|crearOfertaSoloNueva/i);
    });

    test('preserva exactamente el contrato y retorno previo cuando no se pasan opciones', async () => {
        const modelo = {
            crearOferta: jest.fn()
                .mockResolvedValueOnce({ id: 1, es_nueva: true, resultado_persistencia: 'insertada' })
                .mockResolvedValueOnce({ id: 2, fue_actualizada: true, resultado_persistencia: 'actualizada' }),
        };
        const resultado = await guardarLoteOfertasAislado([{ titulo: 'A' }, { titulo: 'B' }], modelo);
        expect(resultado).toEqual({
            guardadas: 1,
            actualizadas: 1,
            reapariciones: 0,
            duplicadas: 1,
            errores: 0,
            detallesErrores: [],
        });
    });
});
