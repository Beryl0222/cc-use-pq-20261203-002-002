import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { listenDesk } from '../src/workbench/server.js';

type Role = 'agent' | 'auditor' | 'editor';

async function open(file: string) {
    const server = listenDesk(file);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return { server, url: 'http://127.0.0.1:' + address.port };
}

async function close(server: Server) {
    if (server.listening) {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}

async function desk(t: TestContext) {
    const dir = await mkdtemp(join(tmpdir(), 'rail-deleg-'));
    const file = join(dir, 'desk.json');
    let live = await open(file);
    let index = 0;
    t.after(async () => {
        await close(live.server);
        await rm(dir, { force: true, recursive: true });
    });
    return {
        file,
        async restart() {
            await close(live.server);
            live = await open(file);
        },
        async call(path: string, body?: unknown, options: { role?: Role; key?: string; actor?: string } = {}) {
            const response = await fetch(live.url + path, {
                method: body === undefined ? 'GET' : 'POST',
                headers: {
                    'content-type': 'application/json',
                    'idempotency-key': options.key ?? ('test-' + ++index),
                    'x-desk-user': options.actor ?? 'tester',
                    'x-desk-role': options.role ?? 'agent',
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            return { status: response.status, ...(await response.json()) };
        },
    };
}

const context = {
    travelers: [
        { id: 'zhong', aliases: ['小钟'] },
        { id: 'tong', aliases: ['小唐'] },
        { id: 'leader', aliases: ['领队'] },
    ],
    legs: [
        { id: 'out', aliases: ['去程'] },
        { id: 'back', aliases: ['返程'] },
    ],
    speaker: 'leader',
};

test('委托登记、传闻核实与有效代转达共同进入交接', async t => {
    const app = await desk(t);
    const register = await app.call('/delegations', {
        id: 'del-zhong', context,
        trustee: 'leader', principal: 'zhong', legs: ['out'], topics: ['quiet', 'window'], relayers: [],
    });
    assert.equal(register.status, 200);
    const duplicate = await app.call('/delegations', {
        id: 'del-zhong', context, trustee: 'leader', principal: 'zhong', legs: ['*'], topics: ['*'],
    });
    assert.equal(duplicate.code, 'delegation_exists');
    const badScope = await app.call('/delegations', {
        id: 'del-bad', context, trustee: 'leader', principal: 'ghost', legs: ['*'], topics: ['*'],
    });
    assert.equal(badScope.code, 'delegation_party');

    const text = '小钟托我说去程别进静音车厢。小钟的同事觉得他会选靠窗。我自己返程靠过道。';
    const opened = await app.call('/cases', { id: 'group-1', text, context });
    assert.equal(opened.status, 200);
    const analysis = opened.result.revisions[0].analysis;
    const quiet = analysis.decisions.find((d: any) => d.key === 'quiet/zhong/out');
    assert.equal(quiet.status, 'usable');
    assert.equal(quiet.bases[0].delegations[0], 'del-zhong');
    const hearsay = analysis.verifications.find((v: any) => v.evidence.text === '他');
    assert.equal(hearsay.code, 'reference_unresolved');
    const hearsayCandidate = analysis.candidates.find((c: any) => c.attribution?.unresolved === '他');

    // 未处理核实待办不能交接
    assert.equal((await app.call('/cases/group-1/handoffs', { id: 'h1', expected: 1 })).code,
        'verification_pending');

    // 人工核定发话来源后仍要核对权限：无委托支持的传闻不能转成可办
    const verify = await app.call('/cases/group-1/verifications', {
        expected: 1, verification: hearsay.id, action: 'verified',
        candidate: hearsayCandidate.id, reason: '同事亲口确认',
    });
    assert.equal(verify.code, 'verification_not_actionable');
    const dismissed = await app.call('/cases/group-1/verifications', {
        expected: 1, verification: hearsay.id, action: 'dismissed',
        candidate: hearsayCandidate.id, reason: '同事说法无法核定，仅供参考',
    });
    assert.equal(dismissed.status, 200);

    const handoff = await app.call('/cases/group-1/handoffs', { id: 'h1', expected: 1 });
    assert.equal(handoff.status, 200);
    assert.deepEqual(handoff.result.lines.map((l: any) => [l.topic, l.basis.kind, l.active]), [
        ['aisle', 'self', true],
        ['quiet', 'delegated', true],
    ]);
    const quietLine = handoff.result.lines.find((l: any) => l.topic === 'quiet');
    assert.equal(quietLine.basis.delegationSnapshot[0].id, 'del-zhong');
    assert.equal(quietLine.basis.chain.kind, 'relay');
});

test('撤销委托只停掉实际依赖它的未签收交接，本人与已签收交接保留', async t => {
    const app = await desk(t);
    await app.call('/delegations', {
        id: 'del-1', context, trustee: 'leader', principal: 'zhong',
        legs: ['out'], topics: ['quiet'], relayers: [],
    });
    const text = '小钟托我说去程别进静音车厢。我自己返程靠过道。';
    await app.call('/cases', { id: 'case-r', text, context });
    const handoff = await app.call('/cases/case-r/handoffs', { id: 'h1', expected: 1 });
    assert.equal(handoff.status, 200);
    // 签收后撤销不影响该交接
    const ack = await app.call('/cases/case-r/handoffs/h1/acknowledge', {});
    assert.equal(ack.status, 200);
    assert.equal(ack.result.state, 'acknowledged');

    // 第二份未签收交接
    const second = await app.call('/cases/case-r/handoffs', { id: 'h2', expected: 1 });
    assert.equal(second.status, 200);
    const effect = await app.call('/delegations/del-1/revoke', { reason: '小钟取消代办' });
    assert.equal(effect.status, 200);
    const stopped = effect.result.stopped.find((s: any) => s.handoffId === 'h2');
    assert.deepEqual(stopped.stoppedLines, ['quiet/zhong/out']);
    assert.deepEqual(stopped.stillActive, ['aisle/leader/back']);

    const work = await app.call('/cases/case-r/work');
    const h2 = work.result.deliveries.find((d: any) => d.id === 'h2');
    assert.equal(h2.state, 'pending');
    assert.deepEqual(h2.activeLines.map((l: any) => l.key), ['aisle/leader/back']);
    assert.deepEqual(h2.stoppedLines.map((l: any) => l.key), ['quiet/zhong/out']);
    const h1 = work.result.deliveries.find((d: any) => d.id === 'h1');
    assert.equal(h1.state, 'acknowledged');
    assert.equal(h1.activeLines.length, 2);

    // 已撤销委托不能再支持新代转达
    const again = await app.call('/analyze', { text, context });
    assert.equal(again.result.decisions.find((d: any) => d.key === 'quiet/zhong/out').status, 'review');
});

test('本人明确要求覆盖代转达，且撤销不影响别人自己的要求', async t => {
    const app = await desk(t);
    await app.call('/delegations', {
        id: 'del-1', context, trustee: 'leader', principal: 'zhong',
        legs: ['*'], topics: ['*'], relayers: [],
    });
    const text = '小钟托我说去程别进静音车厢。小钟去程请不要静音车厢。';
    const preview = await app.call('/analyze', { text, context });
    const decision = preview.result.decisions.find((d: any) => d.key === 'quiet/zhong/out');
    assert.equal(decision.primary.attribution.kind, 'self');
    assert.ok(decision.alternatives.some((c: any) => c.attribution.kind === 'relay'));

    const opened = await app.call('/cases', { id: 'case-o', text, context });
    const handoff = await app.call('/cases/case-o/handoffs', { id: 'h1', expected: 1 });
    assert.equal(handoff.status, 200);
    assert.equal(handoff.result.lines[0].basis.kind, 'self');
    const revoke = await app.call('/delegations/del-1/revoke', { reason: '取消' });
    assert.deepEqual(revoke.result.stopped, []);
});

test('不涉及代办的旧工单在带委托的工作台中照常办理', async t => {
    const app = await desk(t);
    await app.call('/delegations', {
        id: 'del-1', context, trustee: 'leader', principal: 'zhong',
        legs: ['*'], topics: ['*'],
    });
    // 没有 speaker 的上下文走原有路径
    const legacy = { travelers: context.travelers, legs: context.legs };
    const opened = await app.call('/cases', { id: 'plain', text: '小钟去程希望靠窗', context: legacy });
    const decision = opened.result.revisions[0].analysis.decisions[0];
    assert.equal(decision.status, 'usable');
    assert.equal(decision.bases[0].kind, 'self');
    const handoff = await app.call('/cases/plain/handoffs', { id: 'h1', expected: 1 });
    assert.equal(handoff.status, 200);
    assert.equal(handoff.result.lines[0].basis.kind, 'self');
});

test('工作台重启后保留委托状态与交接停用结果', async t => {
    const app = await desk(t);
    await app.call('/delegations', {
        id: 'del-1', context, trustee: 'leader', principal: 'zhong',
        legs: ['out'], topics: ['quiet'],
    });
    await app.call('/cases', { id: 'case-p', text: '小钟托我说去程别进静音车厢', context });
    await app.call('/cases/case-p/handoffs', { id: 'h1', expected: 1 });
    await app.call('/delegations/del-1/revoke', { reason: '取消委托' });
    await app.restart();
    const delegations = await app.call('/delegations');
    assert.equal(delegations.result[0].status, 'revoked');
    const work = await app.call('/cases/case-p/work');
    assert.equal(work.result.deliveries[0].state, 'stopped');
    // 旧 schema 文件缺少完整性以外的字段时仍能识别为校验失败
    const saved = await readFile(app.file, 'utf8');
    await writeFile(app.file, saved.replace('别进静音车厢', '想要静音车厢'));
    await assert.rejects(async () => { listenDesk(app.file); }, /校验/);
});
