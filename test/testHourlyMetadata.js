const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const main = path.join(__dirname, '..', 'main.js');
const source = fs.readFileSync(main, 'utf8');
const adapterRequire = createRequire(main);

describe('hourly object metadata', () => {
    it('names the first forecast Next hourly forecast while preserving IDs and custom names', async () => {
        for (const name of [
            undefined,
            'in 0h',
            'Current conditions',
            'Next hourly forecast',
            'My forecast',
            { en: 'Custom forecast' },
        ]) {
            const objects = new Map();
            if (name !== undefined) {
                objects.set('forecastHourly.0h', { type: 'channel', common: { name, custom: { kept: true } } });
            }
            await vm.runInNewContext(`${source}\nadapter = testAdapter; checkWeatherVariables();`, {
                require: name => (name === '@iobroker/adapter-core' ? {} : adapterRequire(name)),
                module: { parent: true, exports: {} },
                testAdapter: {
                    config: { forecast_hourly: true },
                    log: { debug() {} },
                    setObjectNotExistsAsync: async (id, object) => {
                        if (!objects.has(id)) {
                            objects.set(id, object);
                        }
                    },
                    getObjectAsync: async id => objects.get(id),
                    extendObjectAsync: async (id, patch) => Object.assign(objects.get(id).common, patch.common),
                },
            });
            const first = objects.get('forecastHourly.0h');
            assert.equal(
                first.common.name,
                name === undefined || name === 'in 0h' || name === 'Current conditions' ? 'Next hourly forecast' : name,
            );
            if (name !== undefined) {
                assert.equal(first.common.custom.kept, true);
            }
            assert.equal(objects.get('forecastHourly.1h').common.name, 'in 1h');
            assert.equal(objects.has('forecastHourly.current'), false);
        }
    });

    for (const imperial of [false, true]) {
        it(`keeps public state IDs and provider paths for ${imperial ? 'imperial' : 'metric'} units`, async () => {
            const objects = new Map();
            await vm.runInNewContext(
                `${source}
                adapter = testAdapter;
                nonMetric = testNonMetric;
                checkWeatherVariables();
            `,
                {
                    require: name => (name === '@iobroker/adapter-core' ? {} : adapterRequire(name)),
                    module: { parent: true, exports: {} },
                    testNonMetric: imperial,
                    testAdapter: {
                        config: { forecast_hourly: true },
                        log: { debug() {} },
                        setObjectNotExistsAsync: async (id, object) => objects.set(id, object),
                        getObjectAsync: async id => objects.get(id),
                    },
                },
            );
            const units = imperial ? 'english' : 'metric';
            for (const h of [0, 35]) {
                for (const [state, field, unit] of [
                    ['heatIndex', 'heatindex', imperial ? '°F' : '°C'],
                    ['feelsLike', 'feelslike', imperial ? '°F' : '°C'],
                    ['precipitation', 'qpf', imperial ? 'in' : 'mm'],
                    ['snow', 'snow', imperial ? 'in' : 'cm'],
                    ['mslp', 'mslp', imperial ? 'inHg' : 'hPa'],
                ]) {
                    const object = objects.get(`forecastHourly.${h}h.${state}`);
                    assert.equal(object.native.id, `forecastHourly.${h}h.${field}.${units}`);
                    assert.equal(object.common.unit, unit);
                    assert.equal(object.common.type, 'number');
                    assert.equal(object.common.write, false);
                }
            }
            const ids = [...objects.keys()];
            for (const h of [6, 12, 24]) {
                const parent = `forecastHourly.${h}h.sum`;
                assert.equal(objects.get(parent)?.type, 'channel');
                assert.ok(ids.indexOf(`forecastHourly.${h}h`) < ids.indexOf(parent));
                for (const state of ['precipitation', 'precipitationChance', 'uv']) {
                    const child = `${parent}.${state}`;
                    assert.equal(objects.get(child)?.type, 'state');
                    assert.ok(ids.indexOf(parent) < ids.indexOf(child));
                }
                assert.equal(objects.get(`${parent}.precipitation`).native.id, `forecast.${h}h.sum.qpf.${units}`);
            }
        });
    }

    it('repairs missing sum channels without overwriting existing objects or values', async () => {
        const existingChannel = { type: 'channel', common: { name: 'My 6h summary' }, native: { custom: true } };
        const existingState = {
            type: 'state',
            common: {
                name: 'My precipitation',
                type: 'number',
                role: 'value.rain',
                unit: 'mm',
                read: true,
                write: false,
            },
            native: { id: 'forecast.12h.sum.qpf.metric' },
        };
        const objects = new Map();
        objects.set('forecastHourly.6h.sum', existingChannel);
        objects.set('forecastHourly.12h.sum.precipitation', existingState);
        const beforeChannel = structuredClone(existingChannel);
        const beforeState = structuredClone(existingState);
        await vm.runInNewContext(`${source}\nadapter = testAdapter; checkWeatherVariables();`, {
            require: name => (name === '@iobroker/adapter-core' ? {} : adapterRequire(name)),
            module: { parent: true, exports: {} },
            testAdapter: {
                config: { forecast_hourly: true },
                log: { debug() {} },
                setObjectNotExistsAsync: async (id, object) => {
                    if (!objects.has(id)) {
                        objects.set(id, object);
                    }
                },
                getObjectAsync: async id => objects.get(id),
                extendObjectAsync: async (id, patch) => Object.assign(objects.get(id).common, patch.common),
                setStateAsync: async () => assert.fail('Object initialization must not reset state values'),
            },
        });
        assert.deepEqual(objects.get('forecastHourly.6h.sum'), beforeChannel);
        assert.deepEqual(objects.get('forecastHourly.12h.sum.precipitation'), beforeState);
        assert.equal(objects.get('forecastHourly.12h.sum')?.type, 'channel');
        assert.equal(objects.get('forecastHourly.24h.sum')?.type, 'channel');
    });
});
