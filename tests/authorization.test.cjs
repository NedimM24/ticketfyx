// Compile first, then run node --test tests/*.test.cjs.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

const password = randomUUID();
const promotion = randomUUID();
process.env = { NODE_ENV: 'test', SESSION_SECRET: randomUUID(), DEV_PROMOTION_CODE: promotion };
const hash = require('bcryptjs').hashSync(password, 4);

function stub(name, exports) {
    const id = require.resolve(name);
    require.cache[id] = { id, loaded: true, exports };
}

stub('dotenv/config', {});
stub('connect-pg-simple', session => session.MemoryStore);
stub('../dist/db/pool', { pool: { query } });

let accounts, tickets, comments, candidates, writes;
beforeEach(() => {
    accounts = ['worker', 'developer', 'admin', 'developer'].map((role, i) => ({
        id: i + 1, role, email: 'user' + i + '@example.invalid'
    }));
    tickets = [
        { id: 11, title: 'Shared issue', creator: 4, assigned_developer: 4, status: 'open', priority: 'low' },
        { id: 12, title: 'Second issue', creator: 1, assigned_developer: null, status: 'open', priority: 'low' }
    ];
    comments = [{ id: 21, ticket_id: 11, creator: 4, comment: 'Original' }];
    candidates = writes = 0;
});

const changed = ok => ({ rowCount: ok ? 1 : 0 });
const rows = list => ({ rows: list });

// Check critical SQL predicates as well as simulating their effect on synthetic records.
async function query(text, args = []) {
    const sql = text.trim().replace(/\s+/g, ' ');
    const [a, b, c, d] = args;
    if (sql.startsWith('SELECT')) {
        if (sql.includes('FROM users WHERE email =')) {
            return rows(accounts.filter(u => u.email === a).map(u => ({ ...u, password: hash })));
        }
        if (sql === 'SELECT id, role FROM users WHERE id = $1') {
            return rows(accounts.filter(u => u.id === a).map(({ id, role }) => ({ id, role })));
        }
        if (sql.includes('FROM tickets')) {
            if (sql.includes('WHERE tickets.id = $1')) return rows(tickets.filter(t => t.id === a));
            if (sql.includes('WHERE tickets.creator = $1')) return rows(tickets.filter(t => t.creator === a));
            return rows(tickets);
        }
        if (sql.includes('FROM comments')) return rows(comments.filter(m => m.ticket_id === a));
        candidates++;
        assert.equal(sql, "SELECT id, email FROM users WHERE role = 'developer'");
        return rows(accounts.filter(u => u.role === 'developer').map(({ id, email }) => ({ id, email })));
    }
    writes++;
    if (sql.startsWith('INSERT INTO users')) {
        assert.match(sql, /INSERT INTO users\(email, password\) values \(\$1, \$2\)/i);
        assert.equal(args.length, 2);
        accounts.push({ id: 5, email: a, role: 'worker' });
    } else if (sql.startsWith('UPDATE users')) {
        assert.match(sql, /SET role = 'developer' WHERE id = \$1 AND role = 'worker'/);
        const user = accounts.find(u => u.id === a && u.role === 'worker');
        if (!user) return changed(false);
        user.role = 'developer';
    } else if (sql.startsWith('INSERT INTO tickets')) {
        assert.match(sql, /\(title, description, priority, creator\)/);
        tickets.push({ id: 13, title: a, description: b, priority: c, creator: d });
    } else if (sql.startsWith('INSERT INTO comments')) {
        assert.match(sql, /SELECT \$1, \$2, id FROM tickets WHERE id = \$3/);
        if (!tickets.some(t => t.id === c)) return changed(false);
        comments.push({ id: 22, comment: a, creator: b, ticket_id: c });
    } else if (sql.startsWith('DELETE FROM comments')) {
        assert.equal(sql, 'DELETE FROM comments WHERE id = $1 AND ticket_id = $2');
        const index = comments.findIndex(m => m.id === a && m.ticket_id === b);
        if (index === -1) return changed(false);
        comments.splice(index, 1);
    } else if (sql.startsWith('DELETE FROM tickets')) {
        assert.equal(sql, 'DELETE FROM tickets WHERE id = $1');
        const index = tickets.findIndex(t => t.id === a);
        if (index === -1) return changed(false);
        tickets.splice(index, 1);
    } else {
        const match = /^UPDATE tickets SET (assigned_developer|status|priority) = \$1 WHERE id = \$2/.exec(sql);
        assert.ok(match);
        const ticket = tickets.find(t => t.id === b);
        if (!ticket) return changed(false);
        if (match[1] === 'assigned_developer') {
            assert.match(sql, /AND EXISTS \(SELECT 1 FROM users WHERE id = \$1 AND role = 'developer'\)$/);
            if (!accounts.some(u => u.id === a && u.role === 'developer')) return changed(false);
        }
        ticket[match[1]] = a;
    }
    return changed(true);
}

async function client(t, id) {
    delete require.cache[require.resolve('../dist/routes/indexRouter')];
    delete require.cache[require.resolve('../dist/app')];
    const app = require('../dist/app').default;
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    let cookie = '', token;
    async function request(path, data) {
        const response = await fetch('http://127.0.0.1:' + server.address().port + path, {
            method: data ? 'POST' : 'GET', redirect: 'manual', headers: { cookie },
            body: data && new URLSearchParams({ ...data, _csrf: token })
        });
        const set = response.headers.get('set-cookie');
        if (set) cookie = set.split(';')[0];
        const html = await response.text();
        token = html.match(/name="_csrf" value="([a-f0-9]{64})"/)?.[1] ?? token;
        return { status: response.status, location: response.headers.get('location'), html };
    }
    await request('/login');
    assert.ok(token);
    if (id) {
        const login = await request('/login', { email: accounts[id - 1].email, password });
        assert.equal(login.location, '/');
        const previous = token;
        await request('/');
        assert.ok(previous !== token);
    }
    return request;
}

const adminActions = [
    ['/ticketPage/11/delete', {}],
    ['/ticketPage/11/comments/21/delete', {}],
    ['/ticketPage/11/assign', { devId: 2 }]
];
const developerActions = [
    ['/ticket/11/status', { status: 'resolved' }],
    ['/ticket/11/priority', { priority: 'high' }]
];

test('visitors cannot read shared data or mutate protected resources with a valid form token', async t => {
    const visit = await client(t);
    for (const path of ['/', '/newTicket', '/devRegister', '/ticketPage/11']) {
        const result = await visit(path);
        assert.ok(result.html.includes('action="/login"') && !result.html.includes('Shared issue'));
    }
    for (const [path, body] of [...adminActions, ...developerActions]) {
        assert.equal((await visit(path, body)).location, '/');
    }
    for (const path of ['/newTicket', '/comment/11', '/devRegister']) {
        assert.ok((await visit(path, { comment: 'Blocked', devcode: promotion })).html.includes('action="/login"'));
    }
    assert.equal(writes, 0);
});

for (const id of [1, 2]) {
    test((id === 1 ? 'worker' : 'developer') + ' cannot bypass privileged operations by submitting a role', async t => {
        const visit = await client(t, id);
        const actions = id === 1 ? [...adminActions, ...developerActions] : adminActions;
        for (const [path, data] of actions) {
            assert.equal((await visit(path, { ...data, role: 'admin', userId: 3 })).location, '/');
        }
        assert.equal(writes, 0);
    });
}

test('shared listing, own filter, comments, creation and authorship', async t => {
    const visit = await client(t, 1);
    assert.ok((await visit('/')).html.includes('Shared issue'));
    assert.ok(!(await visit('/?filter=mine&userId=4')).html.includes('Shared issue'));
    assert.ok((await visit('/ticketPage/11')).html.includes('Original'));
    assert.equal((await visit('/comment/11', { comment: 'x' })).status, 400);
    assert.equal((await visit('/comment/11', { comment: 'Shared comment', creator: 3, ticket_id: 12 })).status, 302);
    assert.equal(comments.at(-1).creator, 1);
    assert.equal(comments.at(-1).ticket_id, 11);
    const ticket = { title: 'Worker issue', description: 'Example description', creator: 3, role: 'admin' };
    assert.equal((await visit('/newTicket', { ...ticket, priority: 'urgent' })).status, 400);
    assert.equal((await visit('/newTicket', { ...ticket, priority: 'critical' })).status, 302);
    assert.equal(tickets.at(-1).priority, 'critical');
    assert.equal(tickets.at(-1).creator, 1);
    assert.equal(candidates, 0);
});

test('developer can manage any ticket using only supported status and priority values', async t => {
    const visit = await client(t, 2);
    assert.equal((await visit('/ticketPage/11')).status, 200);
    assert.equal(candidates, 0);
    for (const [field, values] of Object.entries({
        status: ['open', 'in progress', 'testing', 'resolved'],
        priority: ['low', 'medium', 'high', 'critical']
    })) {
        const path = '/ticket/11/' + field;
        for (const data of [{}, { [field]: 'unsupported' }, { [field + '[]']: values[0] }]) {
            const count = writes;
            assert.equal((await visit(path, data)).status, 400);
            assert.equal(writes, count);
        }
        for (const value of values) {
            assert.equal((await visit(path, { [field]: value })).status, 302);
            assert.equal(tickets[0][field], value);
        }
    }
});

test('administrator assignment and deletion enforce eligibility and ticket association', async t => {
    const visit = await client(t, 3);
    assert.ok((await visit('/ticketPage/11')).html.includes('/assign'));
    assert.equal(candidates, 1);
    for (const devId of [1, 3, 99]) {
        assert.equal((await visit('/ticketPage/11/assign', { devId })).status, 404);
        assert.equal(tickets[0].assigned_developer, 4);
    }
    assert.equal((await visit('/ticketPage/11/assign', { devId: 2 })).status, 302);
    assert.equal(tickets[0].assigned_developer, 2);
    assert.equal((await visit('/ticketPage/12/comments/21/delete', {})).status, 404);
    assert.equal(comments.length, 1);
    assert.equal((await visit('/ticketPage/11/comments/21/delete', {})).status, 302);
    assert.equal(comments.length, 0);
    assert.equal((await visit('/ticketPage/11/comments/21/delete', {})).status, 404);
    assert.equal((await visit('/ticketPage/11/delete', {})).status, 302);
    assert.equal(tickets.length, 1);
    assert.equal((await visit('/ticketPage/11/delete', {})).status, 404);
});

test('malformed identifiers fail before writes and absent resources return 404', async t => {
    const visit = await client(t, 3);
    function paths(id) {
        return [
            ['/ticketPage/' + id],
            ['/comment/' + id, { comment: 'Test comment' }],
            [`/ticket/${id}/status`, { status: 'open' }],
            [`/ticket/${id}/priority`, { priority: 'critical' }],
            [`/ticketPage/${id}/assign`, { devId: 2 }],
            ['/ticketPage/11/assign', { devId: id }],
            [`/ticketPage/${id}/delete`, {}],
            [`/ticketPage/${id}/comments/21/delete`, {}],
            [`/ticketPage/11/comments/${id}/delete`, {}]
        ];
    }
    for (const id of ['abc', '-1', '0', '1.5', '1e1', '0xB', '2147483648', '9007199254740993']) {
        for (const [path, data] of paths(id)) {
            assert.equal((await visit(path, data)).status, 400, path);
        }
    }
    assert.equal((await visit('/ticketPage/11/assign', { 'devId[]': 2 })).status, 400);
    assert.equal(writes, 0);
    for (const [path, data] of paths(99)) {
        assert.equal((await visit(path, data)).status, 404, path);
    }
    assert.equal(candidates, 0);
    assert.equal(comments.length, 1);
    assert.equal(tickets.length, 2);
});

test('public registration ignores supplied roles and promotion only affects the current worker', async t => {
    const visitor = await client(t);
    const registration = await visitor('/register', {
        email: 'registered@example.invalid', password, confirmPassword: password, role: 'admin'
    });
    assert.equal(registration.location, '/login');
    assert.equal(accounts.at(-1).role, 'worker');
    const visit = await client(t, 1);
    const data = { role: 'admin', id: 5, userId: 5 };
    assert.equal((await visit('/devRegister', { ...data, devcode: randomUUID() })).status, 403);
    assert.equal(accounts[0].role, 'worker');
    assert.equal((await visit('/devRegister', { ...data, devcode: promotion })).location, '/');
    assert.equal(accounts[0].role, 'developer');
    assert.equal(accounts.at(-1).role, 'worker');
    assert.ok((await visit('/ticketPage/11')).html.includes('/status'));
    assert.equal((await visit('/devRegister')).status, 403);
});
