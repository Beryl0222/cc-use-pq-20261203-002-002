import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listenDesk } from '../src/workbench/server.js';

test('委托接口的角色、范围和幂等保护', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'rail-api-'));
    const server = listenDesk(join(dir, 'desk.json'));
    t.after(async () => {
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
        await rm(dir, { recursive: true, force: true });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    const call = async (path: string, body: unknown, role = 'agent', key = 'k') => {
        const response = await fetch(url + path, {
            method: 'POST',
            headers: {
                'content-type': 'application/json', 'idempotency-key': key,
                'x-desk-user': 'u', 'x-desk-role': role,
            },
            body: JSON.stringify(body),
        });
        return { status: response.status, ...(await response.json()) };
    };
    const ctx = { travelers: [{ id: 'a', aliases: ['甲'] }, { id: 'b', aliases: ['乙'] }], legs: [{ id: 'o', aliases: ['去程'] }] };
    assert.equal((await call('/delegations', { id: 'x', context: ctx, trustee: 'a', principal: 'b', legs: ['*'], topics: ['*'] }, 'auditor')).code, 'role');
    assert.equal((await call('/delegations', { id: 'x', context: ctx, trustee: 'a', principal: 'a', legs: ['*'], topics: ['*'] })).code, 'delegation_self');
    assert.equal((await call('/delegations', { id: 'x', context: ctx, trustee: 'a', principal: 'b', legs: ['*', 'o'], topics: ['*'] })).code, 'scope_wildcard');
    const body = { id: 'd1', context: ctx, trustee: 'a', principal: 'b', legs: ['*'], topics: ['*'] };
    const first = await call('/delegations', body, 'agent', 'same-key');
    assert.equal(first.status, 200);
    const replay = await call('/delegations', body, 'agent', 'same-key');
    assert.equal(replay.replayed, true);
    const changed = await call('/delegations', { ...body, topics: ['quiet'] }, 'agent', 'same-key');
    assert.equal(changed.code, 'request_changed');
    assert.equal((await call('/delegations/nope/revoke', { reason: 'x' })).code, 'delegation_missing');
});
