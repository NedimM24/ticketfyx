// Run with node --test tests/security.test.cjs after compiling TypeScript.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

process.env = { NODE_ENV: 'test' };
const code = randomUUID();
const password = randomUUID();
const email = 'worker@example.invalid';
let role = 'worker';
let hash;
let promotions = 0;

beforeEach(() => {
    process.env = { NODE_ENV: 'test', SESSION_SECRET: randomUUID(), DEV_PROMOTION_CODE: code };
    role = 'worker';
    promotions = 0;
    hash = require('bcryptjs').hashSync(password, 4);
});

function stub(name, exports) {
    const id = require.resolve(name);
    require.cache[id] = { id, loaded: true, exports };
}

stub('dotenv/config', {});
stub('connect-pg-simple', session => session.MemoryStore);
stub('../dist/db/pool', { pool: {
    async query(sql, values) {
        if (sql.includes('INSERT INTO users')) {
            hash = values[1];
            return {};
        }
        if (sql.includes('WHERE email =')) {
            return { rows: values[0] === email ? [{ id: 7, role, password: hash }] : [] };
        }
        if (sql.includes('UPDATE users')) {
            assert.deepEqual(values, [7]);
            assert.match(sql, /SET role = 'developer' WHERE id = \$1 AND role = 'worker'/);
            promotions++;
            role = 'developer';
            return { rowCount: 1 };
        }
        if (sql.includes('FROM users WHERE id')) return { rows: [{ id: 7, role }] };
        if (sql.includes('FROM tickets')) return { rows: [{ id: 1, status: 'open', priority: 'low' }] };
        if (sql.includes('FROM comments')) return { rows: [{ id: 1 }] };
        if (sql.includes("WHERE role = 'developer'")) return { rows: [] };
        throw Error('Unexpected database operation');
    }
} });

async function start(t) {
    delete require.cache[require.resolve("../dist/routes/indexRouter")];
    delete require.cache[require.resolve('../dist/app')];
    const app = require('../dist/app').default;
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
}

function browser(base) {
    let cookie = '';
    return async (path, data, headers = {}) => {
        const response = await fetch(base + path, {
            redirect: 'manual', headers: { cookie, ...headers },
            method: data ? 'POST' : 'GET',
            body: data && new URLSearchParams(data)
        });
        const set = response.headers.get('set-cookie');
        if (set) cookie = set.split(';')[0];
        const html = await response.text();
        return { status: response.status, headers: response.headers, cookie, html,
            token: html.match(/name="_csrf" value="([a-f0-9]{64})"/)?.[1] };
    };
}

test('session authentication, forms, role change and logout', async t => {
    delete process.env.SESSION_SECRET;
    delete process.env.DEV_PROMOTION_CODE;
    delete require.cache[require.resolve('../dist/app')];
    assert.throws(() => require('../dist/app'), /SESSION_SECRET/);
    process.env.SESSION_SECRET = randomUUID();
    const base = await start(t);
    const visit = browser(base);
    hash = undefined;
    const register = await visit('/register');
    assert.ok(register.token);
    const set = register.headers.get('set-cookie');
    assert.ok(set.includes('HttpOnly') && set.includes('SameSite=Lax') && !set.includes('Secure'));
    assert.equal(register.headers.get('cache-control'), 'no-store');
    const csp = register.headers.get('content-security-policy');
    assert.ok(csp.includes('fonts.googleapis.com') && !csp.includes('unsafe-'));
    for (const path of ['/login','/register','/devRegister','/newTicket','/comment/1',
        '/ticket/1/status','/ticket/1/priority','/ticketPage/1/assign','/ticketPage/1/delete',
        '/ticketPage/1/comments/1/delete','/log-out']) {
        assert.equal((await visit(path, {})).status, 403);
        assert.equal((await visit(path, { _csrf: 'a'.repeat(64) })).status, 403);
    }
    const foreign = await browser(base)('/login');
    assert.equal((await visit('/login', { _csrf: foreign.token })).status, 403);
    assert.equal((await visit('/register', { _csrf: register.token, email, password,
        confirmPassword: password })).status, 302);
    assert.ok(hash && hash !== password);
    const login = await visit('/login');
    const failure = await visit('/login', { email, password: randomUUID(), _csrf: login.token });
    assert.equal(failure.headers.get('location'), '/login');
    const success = await visit('/login', { email, password, _csrf: login.token });
    assert.equal(success.headers.get('location'), '/');
    assert.ok(success.cookie && success.cookie !== login.cookie);
    const worker = await visit('/devRegister');
    assert.ok((await visit('/')).html.includes('Become A Dev'));
    assert.ok((await visit('/newTicket')).token === worker.token);
    assert.ok(worker.token && worker.token !== login.token);
    const promote = (token, devcode) => visit('/devRegister', { _csrf: token, devcode, id: 99, role: 'admin' });
    assert.equal((await promote(worker.token, code)).status, 403);
    process.env.DEV_PROMOTION_CODE = code;
    assert.equal((await promote(login.token, code)).status, 403);
    assert.equal((await promote(worker.token, 'invalid')).status, 403);
    assert.equal(promotions, 0);
    const upgraded = await promote(worker.token, code);
    assert.equal(upgraded.status, 302);
    assert.ok(upgraded.cookie !== worker.cookie);
    assert.equal(promotions, 1);
    assert.ok(!(await visit('/')).html.includes('Become A Dev'));
    assert.equal((await visit('/ticket.js')).status, 200);
    const dev = await visit('/ticketPage/1');
    assert.ok(dev.token && dev.token !== worker.token);
    assert.ok(dev.html.includes('/status') && !dev.html.includes('/assign'));
    assert.equal((await promote(dev.token, code)).status, 403);
    assert.equal((await visit('/log-out')).status, 404);
    assert.equal((await visit('/log-out', { _csrf: worker.token })).status, 403);
    role = 'admin';
    const admin = await visit('/ticketPage/1');
    assert.ok(admin.html.includes('/assign'));
    const forms = admin.html.match(/<form\b[\s\S]*?<\/form>/g);
    assert.equal(forms.length, 7);
    assert.ok(forms.every(form => form.includes(admin.token)));
    assert.equal((await visit('/log-out', { _csrf: admin.token })).status, 302);
    assert.ok(!(await visit('/')).html.includes('/log-out'));
});

test('direct requests cannot rotate forwarding headers to evade limits', async t => {
    process.env.NODE_ENV = 'development';
    process.env.TRUST_RAILWAY_PROXY = 'true';
    const base = await start(t);
    for (const [path, max] of [['/login', 15], ['/register', 5]]) {
        for (let i = 0; i <= max; i++) {
            const visit = browser(base);
            const { token } = await visit(path);
            const response = await visit(path, { _csrf: token }, {
                'X-Forwarded-For': '192.0.2.' + i,
                'X-Real-IP': '198.51.100.' + i,
                'X-Forwarded-Proto': 'https'
            });
            if (i < max) assert.equal(response.status, path === '/login' ? 302 : 400);
            else {
                assert.equal(response.status, 429);
                assert.ok(Number(response.headers.get('retry-after')) > 0);
            }
        }
    }
});

test('production cookies, trusted ingress and worker limits across sessions', async t => {
    process.env.NODE_ENV = 'production';
    // Explicit CIDRs take precedence even if Railway mode is requested.
    process.env.TRUST_RAILWAY_PROXY = 'true';
    process.env.TRUSTED_PROXY_CIDRS = '192.0.2.0/24';
    const untrusted = browser(await start(t));
    const direct = await untrusted('/login', undefined, { 'X-Forwarded-Proto': 'https' });
    assert.ok(!direct.cookie);
    assert.equal(direct.headers.get('strict-transport-security'), null);

    process.env.TRUSTED_PROXY_CIDRS = '127.0.0.1/32';
    const base = await start(t);
    role = 'worker';
    for (let i = 0; i <= 5; i++) {
        const visit = browser(base);
        const headers = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '192.0.2.' + i };
        const login = await visit('/login', undefined, headers);
        assert.ok(login.headers.get('set-cookie').includes('Secure'));
        assert.ok(login.headers.get('strict-transport-security'));
        const success = await visit('/login', { _csrf: login.token, email, password }, headers);
        assert.equal(success.headers.get('location'), '/');
        const worker = await visit('/devRegister', undefined, headers);
        const result = await visit('/devRegister', {
            _csrf: worker.token, devcode: i === 5 ? code : 'invalid'
        }, headers);
        assert.equal(result.status, i === 5 ? 429 : 403);
    }
    assert.equal(role, 'worker');
    const visit = browser(base);
    const headers = { 'X-Forwarded-Proto': 'https' };
    const { token } = await visit('/register', undefined, headers);
    for (let i = 0; i <= 5; i++) {
        headers['X-Forwarded-For'] = '192.0.2.' + i + ', 2001:db8::' + i;
        headers['X-Real-IP'] = '198.51.100.' + i;
        const result = await visit('/register', { _csrf: token }, headers);
        assert.equal(result.status, i === 5 ? 429 : 400);
    }
});

test('Railway requires explicit production opt-in and preserves secure login and CSRF', async t => {
    process.env.NODE_ENV = 'production';
    const headers = { 'X-Forwarded-Proto': 'https', 'X-Real-IP': '192.0.2.10' };
    const direct = browser(await start(t));
    assert.ok(!(await direct('/login', undefined, headers)).cookie);

    process.env.TRUST_RAILWAY_PROXY = 'true';
    const visit = browser(await start(t));
    assert.ok(!(await visit('/login')).cookie);
    const login = await visit('/login', undefined, headers);
    assert.ok(login.headers.get('set-cookie')?.includes('Secure'));
    const success = await visit('/login', { email, password, _csrf: login.token }, headers);
    assert.equal(success.headers.get('location'), '/');
    assert.ok(success.headers.get('set-cookie')?.includes('Secure'));
    assert.ok(success.cookie !== login.cookie);
    const home = await visit('/', undefined, headers);
    assert.ok(home.html.includes('Become A Dev'));
    assert.ok(home.token && home.token !== login.token);
    assert.equal((await visit('/log-out', { _csrf: login.token }, headers)).status, 403);
    assert.equal((await visit('/log-out', { _csrf: home.token }, headers)).status, 302);
});

test('Railway limits by X-Real-IP and groups missing or malformed addresses', async t => {
    process.env.NODE_ENV = 'production';
    process.env.TRUST_RAILWAY_PROXY = 'true';
    const visit = browser(await start(t));
    const headers = { 'X-Forwarded-Proto': 'https' };
    const { token } = await visit('/register', undefined, headers);
    const attempt = async extra => (await visit('/register', { _csrf: token }, {
        ...headers, ...extra
    })).status;
    for (let i = 0; i <= 5; i++) {
        const forwarded = { 'X-Forwarded-For': '192.0.2.' + i };
        const expected = i === 5 ? 429 : 400;
        assert.equal(await attempt({ ...forwarded, 'X-Real-IP': '198.51.100.1' }), expected);
        assert.equal(await attempt(i % 2 ? { ...forwarded, 'X-Real-IP': 'invalid-' + i } : forwarded), expected);
    }
    assert.equal(await attempt({ 'X-Real-IP': '198.51.100.2', 'X-Forwarded-For': '192.0.2.5' }), 400);
});
