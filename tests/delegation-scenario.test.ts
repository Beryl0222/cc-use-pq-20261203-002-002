import test from 'node:test';
import assert from 'node:assert/strict';
import { basePolicy } from '../src/language/policy.js';
import { interpret } from '../src/semantics/interpret.js';
import { emptyRegistry } from '../src/semantics/delegation.js';

// 领队留言：受托转达、他人传闻、本人要求三种来源
const context = {
    travelers: [
        { id: 'zhong', aliases: ['小钟'] },
        { id: 'leader', aliases: ['领队'] },
    ],
    legs: [{ id: 'out', aliases: ['去程'] }, { id: 'back', aliases: ['返程'] }],
    speaker: 'leader',
};

test('开场示例三句话分别落到委托可办、传闻待核实、本人可办', () => {
    const registry = emptyRegistry();
    registry.delegations.quiet = {
        id: 'quiet', trustee: 'leader', principal: 'zhong',
        legs: ['out'], topics: ['quiet'], relayers: [],
        status: 'active', createdBy: 'a', createdAt: 1,
    };
    const text = '小钟托我说去程别进静音车厢。小钟的同事觉得他会选靠窗。我自己返程靠过道。';
    const analysis = interpret(text, basePolicy, context, registry);

    // 1. 受托转达：同一项授权覆盖去程+静音，可办
    const quiet = analysis.decisions.find(d => d.key === 'quiet/zhong/out');
    assert.equal(quiet?.status, 'usable');
    assert.equal(quiet?.bases[0].kind, 'delegated');
    assert.equal(quiet?.primary?.attribution?.originator, 'zhong');
    assert.equal(quiet?.primary?.attribution?.speaker, 'leader');

    // 2. 同事说法：指代“他”无法核定，不形成判读，只留核实待办
    assert.equal(analysis.decisions.some(d => d.topic === 'window'), false);
    const hearsay = analysis.verifications.find(v => v.evidence.text === '他');
    assert.equal(hearsay?.code, 'reference_unresolved');

    // 3. 本人返程靠过道：引述结束后的“我”归外层发话人，本人依据可办
    const aisle = analysis.decisions.find(d => d.key === 'aisle/leader/back');
    assert.equal(aisle?.status, 'usable');
    assert.equal(aisle?.bases[0].kind, 'self');
});

test('同一句话在缺委托时把代转达转为待核实，而本人要求不受影响', () => {
    const text = '小钟托我说去程别进静音车厢。我自己返程靠过道。';
    const analysis = interpret(text, basePolicy, context, emptyRegistry());
    assert.equal(analysis.decisions.find(d => d.key === 'quiet/zhong/out')?.status, 'review');
    assert.equal(analysis.verifications.some(v => v.code === 'delegation_missing'), true);
    assert.equal(analysis.decisions.find(d => d.key === 'aisle/leader/back')?.status, 'usable');
});
