import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { listenDesk } from './server.js';

const root = await mkdtemp(join(tmpdir(),'rail-preference-'));
const server = listenDesk(join(root,'desk.json'));
try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port;
    let sequence = 0;
    const call = async (path: string,input?: unknown) => {
        const response = await fetch(base + path,{
            method:input === undefined ? 'GET' : 'POST',
            headers:{
                'x-desk-user':'demo',
                'x-desk-role':'agent',
                'content-type':'application/json',
                'idempotency-key':'demo-' + ++sequence,
            },
            body:input === undefined ? undefined : JSON.stringify(input),
        });
        const data = await response.json();
        assert.equal(response.status,200,JSON.stringify(data));
        return data.result;
    };
    const context = {
        travelers:[{id:'jia',aliases:['小贾']},{id:'wu',aliases:['吴老师']}],
        legs:[{id:'out',aliases:['去程']},{id:'back',aliases:['返程']}],
    };
    const text = '小贾去程希望靠窗。小贾去程希望靠过道。吴老师返程请不要静音车厢。';
    const inbox = await call('/intake/preview',{messages:[{id:'desk-demo',text,context}]});
    assert.equal(inbox.items[0].disposition.questions[0].code,'seat_side');
    assert.equal(inbox.items[0].disposition.questions.length,1);
    await call('/cases',{id:'desk-demo',text,context});
    const first = await call('/cases/desk-demo/triage');
    assert.equal(first.phase,'clarify');
    const clarified = '小贾去程希望靠窗。吴老师返程请不要静音车厢。';
    await call('/cases/desk-demo/revisions',{expected:1,text:clarified});
    const second = await call('/cases/desk-demo/triage');
    assert.equal(second.phase,'ready');
    const result = await call('/cases/desk-demo/handoffs',{id:'handoff-1',expected:2});
    assert.equal(result.nonBinding,true);
    assert.equal(result.lines.length,2);
    assert.deepEqual(result.lines.map((row: {polarity: string; topic: string}) => [row.topic,row.polarity]),
        [['quiet','avoid'],['window','favor']]);

    // 代办场景：领队留言里既有受托转达，也有无法核实的传闻，还有本人要求。
    const groupContext = {
        travelers:[
            {id:'zhong',aliases:['小钟']},
            {id:'leader',aliases:['领队']},
        ],
        legs:[{id:'out',aliases:['去程']},{id:'back',aliases:['返程']}],
        speaker:'leader',
    };
    await call('/delegations',{
        id:'deleg-zhong',context:groupContext,
        trustee:'leader',principal:'zhong',legs:['out'],topics:['quiet','window'],relayers:[],
    });
    const groupText = '小钟托我说去程别进静音车厢。小钟的同事觉得他会选靠窗。我自己返程靠过道。';
    const groupCase = await call('/cases',{id:'desk-group',text:groupText,context:groupContext});
    const verifications = groupCase.revisions[0].analysis.verifications;
    assert.equal(verifications[0].code,'reference_unresolved');
    const hearsay = groupCase.revisions[0].analysis.candidates
        .find((candidate: {attribution?: {unresolved?: string}}) => candidate.attribution?.unresolved === '他');
    await call('/cases/desk-group/verifications',{
        expected:1,verification:verifications[0].id,action:'dismissed',
        candidate:hearsay.id,reason:'同事说法无法核定，仅供参考',
    });
    const groupHandoff = await call('/cases/desk-group/handoffs',{id:'handoff-group',expected:1});
    assert.deepEqual(groupHandoff.lines.map((row: {basis: {kind: string}; topic: string}) =>
        [row.topic,row.basis.kind]),[['aisle','self'],['quiet','delegated']]);
    console.log(JSON.stringify({
        firstQuestion:first.questions[0].question,
        handoff:result,
        delegationHandoff:groupHandoff,
    },null,2));
} finally {
    server.closeAllConnections();
    if (server.listening) {
        await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
    }
    await rm(root,{recursive:true,force:true});
}
