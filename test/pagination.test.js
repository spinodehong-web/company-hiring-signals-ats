import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const main = process.env.ACTOR_MAIN ? path.resolve(process.env.ACTOR_MAIN) : path.join(root, 'src/main.js');
const WD = 'https://acme.wd5.myworkdayjobs.com/Careers';
let server, port, temp, preload;

const boards = {
    workday: WD,
    smartrecruiters: 'smartrecruiters:acme',
    teamtailor: 'teamtailor:acme',
};

before(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'hiring-pagination-'));
    server = http.createServer(async (req, res) => {
        try {
            let body = '';
            for await (const chunk of req) body += chunk;
            const { id, url, options } = JSON.parse(body);
            const f = fixtures.get(id);
            const u = new URL(url);
            const result = f.respond(u, options || {});
            if (result?.destroy) { req.socket.destroy(); return; }
            if (!result) { res.writeHead(404); res.end('not found'); return; }
            const status = result.status || 200;
            res.writeHead(status, { 'content-type': result.xml !== undefined ? 'application/xml' : 'application/json', ...(result.headers || {}) });
            res.end(result.raw ?? result.xml ?? JSON.stringify(result.json));
        } catch (err) {
            res.writeHead(500); res.end(String(err));
        }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    preload = path.join(temp, 'preload.mjs');
    await fs.writeFile(preload, `
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
    const url = typeof input === 'string' ? input : input.url || String(input);
    const r = await originalFetch('http://127.0.0.1:' + process.env.MOCK_PORT, {
        method: 'POST',
        body: JSON.stringify({ id: process.env.MOCK_ID, url, options: { method: options.method, body: options.body } }),
    });
    const text = await r.text();
    const response = new Response(text, { status: r.status, headers: r.headers });
    Object.defineProperty(response, 'url', { value: url });
    return response;
};
const originalTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => originalTimeout(fn, [800, 1600, 3200, 6400].includes(ms) ? 1 : ms, ...args);
`);
});

after(async () => {
    if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
    if (temp) await fs.rm(temp, { recursive: true, force: true });
});

const fixtures = new Map();
let counter = 0;

async function listFiles(dir) {
    try { return await fs.readdir(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}

async function fixture(t, ats = 'workday', count = 25) {
    const id = String(++counter);
    const dir = path.join(temp, id);
    const storage = path.join(dir, 'storage');
    await fs.mkdir(storage, { recursive: true });
    const f = {
        id, ats, count, mode: 'ok', dir, storage, requests: [],
        company: boards[ats] || ats,
        extraCompanies: [],
        respond(u, options) {
            if (u.hostname === 'boards-api.greenhouse.io') {
                return { json: { jobs: [{ id: 900, title: 'Healthy company job' }], meta: { total: 1 } } };
            }
            if (u.hostname === 'acme.example') {
                return { raw: '<html><a href="' + WD + '">Careers</a></html>' };
            }
            let kind = null;
            if (u.hostname === 'acme.wd5.myworkdayjobs.com') kind = 'workday';
            if (u.hostname === 'api.smartrecruiters.com') kind = 'smartrecruiters';
            if (u.hostname === 'acme.teamtailor.com') kind = 'teamtailor';
            if (!kind) return null;
            const body = options.body ? JSON.parse(options.body) : {};
            const offset = kind === 'workday' ? Number(body.offset || 0) : Number(u.searchParams.get('offset') || 0);
            f.requests.push({ kind, offset, facets: body.appliedFacets || {} });
            const size = kind === 'workday' ? 20 : 100;
            let indices = Array.from({ length: f.count }, (_, i) => i + 1);

            if (kind === 'workday' && f.mode.startsWith('facet')) {
                const facet = body.appliedFacets?.timeType?.[0];
                const all = indices;
                if (facet === 'a') indices = all.slice(0, 1100);
                if (facet === 'b') indices = all.slice(1100);
                if (facet && offset > 0 && f.mode === 'facet-fail') return { status: 403, json: { error: 'forbidden' } };
                const page = indices.slice(offset, offset + size).map(workdayJob);
                return { json: {
                    total: offset ? 0 : Math.min(indices.length, 2000),
                    jobPostings: page,
                    facets: f.mode === 'facet-none' ? [] : [{ facetParameter: 'timeType', values: [
                        { id: 'a', count: 1100 }, { id: 'b', count: f.count - 1100 },
                    ] }],
                } };
            }

            if (offset > 0) {
                if (f.mode === '500') return { status: 500, json: { error: 'server error' } };
                if (f.mode === '403') return { status: 403, json: { total: 0, jobPostings: [], content: [] } };
                if (f.mode === '404') return { status: 404, json: { error: 'not found' } };
                if (f.mode === '429') return { status: 429, json: { error: 'rate limited' } };
                if (f.mode === 'network') return { destroy: true };
                if (f.mode === 'json') return { raw: '{broken json' };
                if (f.mode === 'shape') return { json: { total: 0 } };
                if (f.mode === 'empty-page') {
                    if (kind === 'workday') return { json: { total: 0, jobPostings: [] } };
                    if (kind === 'smartrecruiters') return { json: { totalFound: f.count, content: [] } };
                    return { xml: '<rss><channel><title>Acme</title><item>' };
                }
                if (f.mode === 'repeat') {
                    return render(kind, indices.slice(0, size), 0, f.count, offset);
                }
                if (f.mode === 'changed-total' && kind !== 'teamtailor') {
                    {
                        const changed = render(kind, indices.slice(offset, offset + size), offset, f.count + 1, offset);
                        if (kind === 'workday') changed.json.total = f.count + 1;
                        return changed;
                    }
                }
            }
            if (f.mode === 'first-json') return { raw: 'not json' };
            if (f.mode === 'limit') {
                if (kind === 'teamtailor') {
                    const page = Array.from({ length: 100 }, (_, i) => offset + i + 1);
                    return render(kind, page, offset, 100000, offset);
                }
                if (kind === 'smartrecruiters') return { json: { totalFound: 5001, content: [{ id: '1', name: 'Job' }] } };
                if (kind === 'workday') {
                    const page = Array.from({ length: 20 }, (_, i) => workdayJob(offset + i + 1));
                    return { json: { jobPostings: page } };
                }
            }
            const page = indices.slice(offset, offset + size);
            const result = render(kind, page, offset, f.count, offset);
            if (f.mode === 'no-total' && result.json) {
                delete result.json.total;
                delete result.json.totalFound;
            }
            return result;
        },
    };
    fixtures.set(id, f);
    t.after(() => fixtures.delete(id));

    f.snapshot = async () => {
        const d = path.join(storage, 'key_value_stores', 'test-snapshots');
        const names = (await listFiles(d)).filter((n) => n.startsWith('SNAPSHOT-') && !n.includes('__metadata__')).sort();
        const out = {};
        for (const n of names) out[n] = await fs.readFile(path.join(d, n), 'utf8');
        return out;
    };
    f.countSnapshot = async () => {
        const snaps = await f.snapshot();
        const values = Object.values(snaps).map((v) => JSON.parse(v));
        const own = values.find((v) => v.companyKey.startsWith(ats + ':'));
        return own ? Object.keys(own.jobs).length : null;
    };
    f.run = async () => {
        await fs.rm(path.join(storage, 'datasets'), { recursive: true, force: true });
        await fs.rm(path.join(storage, 'key_value_stores', 'default'), { recursive: true, force: true });
        await fs.mkdir(path.join(storage, 'key_value_stores', 'default'), { recursive: true });
        await fs.writeFile(path.join(storage, 'key_value_stores', 'default', 'INPUT.json'), JSON.stringify({
            companies: [f.company, ...f.extraCompanies],
            includeDescription: false,
            trackChanges: true,
            snapshotStoreName: 'test-snapshots',
        }));
        f.requests = [];
        const env = { ...process.env, CRAWLEE_STORAGE_DIR: storage, APIFY_LOCAL_STORAGE_DIR: storage,
            CRAWLEE_PURGE_ON_START: '0', APIFY_PURGE_ON_START: '0', APIFY_IS_AT_HOME: '0',
            MOCK_PORT: String(port), MOCK_ID: id, ACTOR_TEST_MODE: '1' };
        for (const k of Object.keys(env)) {
            if (/^(APIFY_TOKEN|APIFY_API_TOKEN|ACTOR_RUN_ID|APIFY_DEFAULT_.*|ACTOR_DEFAULT_.*)$/.test(k)) delete env[k];
        }
        const { code, output } = await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, main], { cwd: dir, env });
            let output = '';
            child.stdout.on('data', (d) => { output += d; });
            child.stderr.on('data', (d) => { output += d; });
            const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
            child.on('error', reject);
            child.on('close', (code) => { clearTimeout(timer); resolve({ code, output }); });
        });
        assert.equal(code, 0, output);
        const summary = JSON.parse(await fs.readFile(path.join(storage, 'key_value_stores', 'default', 'RUN_SUMMARY'), 'utf8'));
        const ds = path.join(storage, 'datasets', 'default');
        const rows = [];
        for (const n of (await listFiles(ds)).filter((n) => /^\d+\.json$/.test(n)).sort()) {
            rows.push(JSON.parse(await fs.readFile(path.join(ds, n), 'utf8')));
        }
        return { summary, rows, report: summary.companies.find((c) => c.input === f.company), output };
    };
    return f;
}

function workdayJob(i) {
    return { title: 'Engineer ' + i, externalPath: '/job/Engineer_' + i, bulletFields: [String(i)], locationsText: 'Remote' };
}

function render(kind, indices, pageOffset, total, responseOffset) {
    if (kind === 'workday') return { json: { total: responseOffset === 0 ? total : 0, jobPostings: indices.map(workdayJob) } };
    if (kind === 'smartrecruiters') return { json: { offset: responseOffset, limit: 100, totalFound: total, content: indices.map((i) => ({ id: String(i), name: 'Engineer ' + i })) } };
    return { xml: '<rss version="2.0"><channel><title>Acme</title>' + indices.map((i) =>
        '<item><title>Engineer ' + i + '</title><link>https://acme.teamtailor.com/jobs/' + i + '</link></item>').join('') + '</channel></rss>' };
}

function events(result, type, ats) {
    return result.rows.filter((r) => r.changeType === type && (!ats || r.ats === ats));
}

async function assertFailed(f, before, expectedStatus = 'fetch-failed') {
    const r = await f.run();
    assert.equal(r.report.status, expectedStatus, r.output);
    assert.equal(r.summary.companiesFailed, 1);
    assert.ok(r.report.error, 'failure must include an error');
    assert.equal(r.summary.closedJobs, 0);
    assert.equal(r.summary.newJobs, 0);
    assert.equal(r.rows.filter((x) => x.ats === f.ats).length, 0, 'no partial rows or diffs for failed company');
    const after = await f.snapshot();
    for (const [key, value] of Object.entries(before)) assert.equal(after[key], value, 'previous snapshot must remain byte-for-byte unchanged');
    if (!f.extraCompanies.length) assert.deepEqual(after, before);
    assert.ok(r.summary.errors.some((e) => e.input === f.company && e.error));
    return r;
}

test('Workday acceptance: 25 -> page 2 HTTP 500 -> recovery 25 -> complete 24', async (t) => {
    const f = await fixture(t);
    const base = await f.run();
    assert.equal(base.report.status, 'ok');
    assert.equal(await f.countSnapshot(), 25);
    assert.deepEqual(f.requests.map((r) => r.offset), [0, 20]);
    const before = await f.snapshot();

    f.mode = '500';
    const failed = await assertFailed(f, before);
    assert.match(failed.report.error, /Workday.*offset 20.*500/);
    assert.equal(await f.countSnapshot(), 25);
    assert.equal(f.requests.filter((r) => r.offset === 20).length, 4, 'existing retries are exhausted');

    f.mode = 'ok';
    const recovered = await f.run();
    assert.equal(recovered.report.status, 'ok');
    assert.equal(recovered.summary.newJobs, 0);
    assert.equal(recovered.summary.closedJobs, 0);
    assert.equal(events(recovered, 'new').length, 0);
    assert.equal(await f.countSnapshot(), 25);

    f.count = 24;
    const reduced = await f.run();
    assert.equal(reduced.report.status, 'ok');
    assert.equal(reduced.summary.closedJobs, 1);
    assert.deepEqual(events(reduced, 'closed').map((r) => r.jobId), ['25']);
    assert.equal(reduced.summary.newJobs, 0);
    assert.equal(await f.countSnapshot(), 24);
    t.diagnostic('25 baseline; HTTP 500 -> failed, snapshot 25, closed 0; recovery -> added 0; complete 24 -> closed 1, snapshot 24');
});

test('Workday network error preserves snapshot and does not block other companies', async (t) => {
    const f = await fixture(t);
    await f.run();
    const before = await f.snapshot();
    f.mode = 'network';
    f.extraCompanies = ['greenhouse:healthy'];
    const r = await assertFailed(f, before);
    assert.match(r.report.error, /Network error/);
    assert.equal(r.summary.companiesResolved, 1);
    assert.equal(await f.countSnapshot(), 25);
    f.mode = 'ok';
    f.extraCompanies = [];
    const recovered = await f.run();
    assert.equal(recovered.summary.newJobs, 0);
    assert.equal(recovered.summary.closedJobs, 0);
});

for (const mode of ['403', '404', '429', 'json', 'shape', 'empty-page', 'repeat', 'changed-total', 'first-json']) {
    test('Workday rejects incomplete response: ' + mode, async (t) => {
        const f = await fixture(t);
        await f.run();
        const before = await f.snapshot();
        f.mode = mode;
        await assertFailed(f, before);
    });
}

test('failed initial scrape does not create a partial baseline', async (t) => {
    const f = await fixture(t);
    f.mode = '403';
    await assertFailed(f, {});
    assert.equal(await f.countSnapshot(), null);
    f.mode = 'ok';
    const r = await f.run();
    assert.equal(events(r, 'baseline').length, 25);
});

for (const ats of ['workday', 'smartrecruiters', 'teamtailor']) {
    test(ats + ': complete empty response closes previous jobs and saves zero jobs', async (t) => {
        const f = await fixture(t, ats, 2);
        await f.run();
        f.count = 0;
        const r = await f.run();
        assert.equal(r.report.status, 'ok', r.output);
        assert.equal(r.summary.closedJobs, 2);
        assert.equal(await f.countSnapshot(), 0);
        const again = await f.run();
        assert.equal(again.report.status, 'ok');
        assert.equal(again.summary.closedJobs, 0);
        assert.equal(again.summary.newJobs, 0);
    });
}

for (const ats of ['smartrecruiters', 'teamtailor']) {
    test(ats + ': paginated failure, recovery, and genuine closure', async (t) => {
        const f = await fixture(t, ats, 105);
        await f.run();
        assert.equal(await f.countSnapshot(), 105);
        const before = await f.snapshot();
        for (const mode of ['403', 'json', 'empty-page', 'repeat']) {
            f.mode = mode;
            await assertFailed(f, before);
        }
        f.mode = 'ok';
        const recovered = await f.run();
        assert.equal(recovered.report.status, 'ok');
        assert.equal(recovered.summary.newJobs, 0);
        assert.equal(recovered.summary.closedJobs, 0);
        f.count = 104;
        const reduced = await f.run();
        assert.equal(reduced.summary.closedJobs, 1);
        assert.equal(await f.countSnapshot(), 104);
    });
}

test('exact full final pages terminate successfully', async (t) => {
    const w = await fixture(t, 'workday', 20);
    const tt = await fixture(t, 'teamtailor', 100);
    const sr = await fixture(t, 'smartrecruiters', 100);
    for (const f of [w, tt, sr]) {
        const r = await f.run();
        assert.equal(r.report.status, 'ok', r.output);
        assert.equal(await f.countSnapshot(), f.count);
    }
    assert.deepEqual(tt.requests.map((r) => r.offset), [0, 100]);
});

test('responses without totals continue until the final page', async (t) => {
    for (const ats of ['workday', 'smartrecruiters']) {
        const f = await fixture(t, ats, ats === 'workday' ? 25 : 105);
        f.mode = 'no-total';
        const r = await f.run();
        assert.equal(r.report.status, 'ok', r.output);
        assert.equal(await f.countSnapshot(), f.count);
    }
});

for (const ats of ['workday', 'smartrecruiters', 'teamtailor']) {
    test(ats + ': pagination limit fails without overwriting snapshot', async (t) => {
        const f = await fixture(t, ats, 2);
        await f.run();
        const before = await f.snapshot();
        f.mode = 'limit';
        const r = await assertFailed(f, before);
        assert.match(r.report.error, /limit/);
    });
}

test('Workday boards above 2000 are fully collected through facets', async (t) => {
    const f = await fixture(t, 'workday', 2005);
    f.mode = 'facet';
    const r = await f.run();
    assert.equal(r.report.status, 'ok', r.output);
    assert.equal(await f.countSnapshot(), 2005);
    const before = await f.snapshot();
    f.mode = 'facet-fail';
    await assertFailed(f, before);
    f.mode = 'facet-none';
    await assertFailed(f, before);
});

test('website discovery records incomplete pagination as a failure', async (t) => {
    const f = await fixture(t);
    f.company = 'https://acme.example/careers';
    await f.run();
    const before = await f.snapshot();
    f.mode = '403';
    const r = await assertFailed(f, before, 'not-found');
    assert.match(r.report.error, /incomplete scrape/);
});
