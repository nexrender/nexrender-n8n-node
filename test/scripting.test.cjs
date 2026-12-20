const test = require('node:test');
const assert = require('node:assert/strict');
const { Nexrender } = require('../dist/nodes/Nexrender/Nexrender.node.js');

const node = new Nexrender();
const baseURL = 'https://api.example.test/api/v2';

async function run(params, response) {
    const requests = [];
    const [results] = await node.execute.call({
        getInputData: () => [{ json: {} }],
        getNodeParameter: (key, _, fallback) => params[key] ?? fallback,
        getCredentials: async () => ({ domain: baseURL + '/' }),
        getNode: () => node.description,
        continueOnFail: () => false,
        helpers: {
            httpRequestWithAuthentication: async (name, request) => {
                assert.equal(name, 'nexrenderApi');
                assert.equal(request.baseURL, request.url.startsWith('/v3/') ? 'https://api.example.test/api' : baseURL);
                requests.push(request);
                return request.returnFullResponse ? { statusCode: 201, body: response } : response;
            },
        },
    });
    assert.equal(requests.length, 1);
    assert.deepEqual(results, [{ json: response, pairedItem: { item: 0 } }]);
    return requests[0];
}

test('job editor and transport let the same team check AE and Lottie independently', async () => {
    const fields = node.description.properties;
    const field = fields.find(f => f.name === 'scriptingBackend');
    assert.deepEqual(field.displayOptions.show, { resource: ['job'], operation: ['getScriptingCapabilities'] });
    assert.deepEqual(field.options.map(o => o.value), ['ae', 'lottie']);
    for (const backend of ['ae', 'lottie']) {
        const enabled = backend === 'lottie';
        const request = await run({ resource: 'job', operation: 'getScriptingCapabilities', scriptingBackend: backend },
            { version: 1, backend, enabled, capabilities: enabled ? [
                'comp.info', 'expressions.ae',
                'keys.text.list', 'keys.text.replace', 'keys.text.valueAt',
                'layer.activeAt', 'layer.addImage', 'layer.addShape', 'layer.blendingMode.get',
                'layer.blendingMode.set', 'layer.fromComp', 'layer.info', 'layer.setParent',
                'layer.sourceRectAt', 'layer.toComp',
                'property.get', 'property.info', 'property.keys.list', 'property.keys.replace',
                'property.list', 'property.set', 'property.valueAt', 'solid.color.get', 'solid.color.set',
                'text.info', 'text.set',
            ] : [] });
        assert.equal(request.method, 'GET');
        assert.equal(request.url, '/scripting/capabilities');
        assert.deepEqual(request.qs, { backend });
    }
});

test('discovery rejects an unknown renderer', async () => {
    await assert.rejects(run({
        resource: 'job', operation: 'getScriptingCapabilities', scriptingBackend: 'unknown',
    }, {}), /Choose After Effects or Lottie/);
});

const stored = { template: { id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', composition: 'Main' } };
const script = {
    type: 'script', src: 'data:text/javascript,nx.log(nx.params.get("label"))',
    parameters: [
        { key: 'label', value: 'Résumé' },
        { key: 'values', type: 'array', value: [false, null, '', 0] },
        { key: 'hero', value: 'https://assets.example.test/hero.png' },
    ],
};
const direct = { ...stored, assets: [{ type: 'text', layerName: 'Title', value: 'First' }, script] };
const linked = {
    template: { src: 'https://assets.example.test/promo.json' },
    settings: { engine: 'lottie', type: 'video' },
    assets: [{ ...script, src: 'https://assets.example.test/p.js', digest: '8bc75fd58ee37ea7951ba8542035e84403d112b8898e6f723ae8dcd2b42834d3' }],
};
const selectedAnimation = {
    template: { src: 'https://assets.example.test/promo.lottie', composition: 'Main' },
    settings: { engine: 'lottie', type: 'video', quality: 'draft' },
    assets: [{ type: 'script', src: "data:text/javascript,nx.transform.position.set(nx.project.root.layer('Badge'), [8, 0])" }],
};
const mediaLayer = {
    ...stored,
    assets: [{
        type: 'script', src: 'https://assets.example.com/add-logo.js',
        parameters: [{ key: 'logoUrl', value: 'https://assets.example.com/logo.png' }],
    }],
};
const legacy = {
    ...stored, assets: [
        { type: 'script', src: 'data:text/javascript,nexrender.log(NX.get("k"))', parameters: [{ key: 'k', value: false }] },
        { type: 'script', src: 'https://assets.example.test/legacy.jsx', keyword: 'MY', sandbox: true },
    ],
};
const interleaved = { ...stored, assets: [script, direct.assets[0], legacy.assets[0]] };
const child = { ...direct, type: 'job' };

for (const [name, resource, operation, endpoint, body] of [
    ['stored', 'job', 'create', '/jobs', direct],
    ['linked', 'job', 'create', '/jobs', linked],
    ['selected animation', 'job', 'create', '/jobs', selectedAnimation],
    ['new media layer', 'job', 'create', '/jobs', mediaLayer],
    ['legacy', 'job', 'create', '/jobs', legacy],
    ['interleaved', 'job', 'create', '/jobs', interleaved],
    ['nested', 'job', 'create', '/jobs', { ...stored, assets: [{ ...child, layerName: 'Child' }] }],
    ['batch', 'batch', 'create', '/batches', { jobs: [direct, linked, legacy] }],
    ['join', 'job', 'join', '/jobs/join', { assets: [child, { type: 'video', src: 'https://assets.example.test/file.mp4' }] }],
]) {
    test(name + ' preserves scripts and asset order for both object and JSON input', async () => {
        for (const input of [structuredClone(body), JSON.stringify(body)]) {
            const request = await run({ resource, operation, body: input }, { status: 'queued' });
            assert.equal(request.method, 'POST');
            assert.equal(request.url, endpoint);
            assert.deepEqual(request.body, body);
        }
    });
}

test('linked and stored Lottie inputs keep ordinary payloads without a script asset', async () => {
    const jobs = [
        { template: linked.template, settings: linked.settings },
        { template: selectedAnimation.template, settings: selectedAnimation.settings, assets: [direct.assets[0]] },
        { ...stored, settings: { type: 'video', quality: 'draft' } },
    ];
    for (const body of jobs) {
        for (const input of [structuredClone(body), JSON.stringify(body)]) {
            const request = await run({ resource: 'job', operation: 'create', body: input }, { status: 'queued' });
            assert.equal(request.method, 'POST');
            assert.equal(request.url, '/jobs');
            assert.deepEqual(request.body, body);
        }
    }
});

test('template processing preserves Lottie errors independently of the job API', async () => {
    const body = { displayName: 'Badge', type: 'lottie' };
    const templateId = stored.template.id;
    const created = await run({ resource: 'template', operation: 'create', body }, {
        template: { ...body, id: templateId, status: 'awaiting_upload' },
    });
    assert.equal(created.url, '/templates');
    assert.deepEqual(created.body, body);
    for (const [operation, endpoint] of [['get', '/templates/'], ['getMetadata', '/v3/templates/']]) {
        const fetched = await run({ resource: 'template', operation, templateId }, {
            ...body, id: templateId, status: 'error', error: 'LOTTIE_EMBEDDED_EXPRESSION',
        });
        assert.equal(fetched.url, endpoint + templateId);
    }
});

test('job get retains both Lottie routes, a zero count, and failures without attempts', async () => {
    const attempt = {
        mode: 'isolated', profile: 'nx/1', backend: 'lottie', status: 'finished', logs: [], warnings: [],
    };
    const responses = [
        { status: 'finished' },
        { status: 'error', stats: { error: 'LOTTIE_EMBEDDED_EXPRESSION' } },
        { status: 'finished', scripting: { attempts: [{ ...attempt, route: 'actions', operations: 0 }] } },
        { status: 'finished', scripting: { attempts: [{ ...attempt, route: 'lottie-fallback', operations: 5 }] } },
    ];
    for (const response of responses) {
        for (const waitUntilDone of [false, true]) {
            const request = await run({ resource: 'job', operation: 'get', jobId: 'job1', waitUntilDone }, response);
            assert.equal(request.url, '/jobs/job1');
        }
    }
});

test('job get retains attempts and optional-operation warnings', async () => {
    const response = {
        status: 'finished',
        scripting: { attempts: [{ profile: 'nx/1', backend: 'lottie', logs: ['ok'], warnings: [{ code: 'FEATURE_SKIPPED' }] }] },
    };
    for (const waitUntilDone of [false, true]) {
        const request = await run({ resource: 'job', operation: 'get', jobId: 'job1', waitUntilDone }, response);
        assert.equal(request.url, '/jobs/job1');
    }
});

test('job get retains an interrupted attempt and a failed retry', async () => {
    const response = {
        status: 'error',
        scripting: {
            attempts: [
                { mode: 'isolated', backend: 'ae', status: 'interrupted' },
                { mode: 'isolated', backend: 'ae', status: 'error', errorCode: 'SCRIPT_INTEGRITY' },
            ],
        },
    };
    await run({ resource: 'job', operation: 'get', jobId: 'job1', waitUntilDone: true }, response);
});

test('continue on fail preserves scripting error codes without returning the full response', async () => {
    const errors = [
        { response: { status: 400, data: { errorCode: 'SCRIPT_INTEGRITY', error: 'Digest mismatch', private: 'omit' } } },
        { cause: { response: { status: 403, body: '{"errorCode":"SCRIPTING_DISABLED","error":"Disabled"}' } } },
        { statusCode: 400, error: { errorCode: 'INVALID_SCRIPT', error: 'Invalid input' } },
        { statusCode: 503, error: { errorCode: 'SCRIPTING_UNAVAILABLE', error: 'Check workers' } },
        { statusCode: 503, error: { errorCode: 'LOTTIE_RENDER_UNAVAILABLE', error: 'Unavailable' } },
        { statusCode: 403, error: { errorCode: 'LOTTIE_RENDER_DISABLED', error: 'Disabled' } },
        { response: { status: 401, data: { error: 'Unauthorized' } } },
    ];
    const params = { resource: 'job', operation: 'create', body: linked };
    let calls = 0;
    const [results] = await node.execute.call({
        getInputData: () => errors.map(() => ({ json: {} })),
        getNodeParameter: key => params[key],
        getCredentials: async () => ({ domain: baseURL }),
        getNode: () => node.description,
        continueOnFail: () => true,
        helpers: { async httpRequestWithAuthentication() { throw errors[calls++]; } },
    });
    assert.equal(calls, errors.length);
    assert.deepEqual(results, [
        { errorCode: 'SCRIPT_INTEGRITY', error: 'HTTP 400: Digest mismatch' },
        { errorCode: 'SCRIPTING_DISABLED', error: 'HTTP 403: Disabled' },
        { errorCode: 'INVALID_SCRIPT', error: 'HTTP 400: Invalid input' },
        { errorCode: 'SCRIPTING_UNAVAILABLE', error: 'HTTP 503: Check workers' },
        { errorCode: 'LOTTIE_RENDER_UNAVAILABLE', error: 'HTTP 503: Unavailable' },
        { errorCode: 'LOTTIE_RENDER_DISABLED', error: 'HTTP 403: Disabled' },
        { error: 'HTTP 401: Unauthorized' },
    ].map((json, item) => ({ json, pairedItem: { item } })));
});
