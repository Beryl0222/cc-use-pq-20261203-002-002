import test from 'node:test';
import assert from 'node:assert/strict';
import { basePolicy } from '../src/language/policy.js';
import { interpret } from '../src/semantics/interpret.js';
import { emptyRegistry } from '../src/semantics/delegation.js';

const context = {
    travelers: [
        { id: 'zhong', aliases: ['小钟'] },
        { id: 'leader', aliases: ['领队'] },
    ],
    legs: [{ id: 'out', aliases: ['去程'] }, { id: 'back', aliases: ['返程'] }],
    speaker: 'leader',
};
const registry = emptyRegistry();
registry.delegations.d1 = {
    id: 'd1', trustee: 'leader', principal: 'zhong', legs: ['out'],
    topics: ['quiet'], relayers: [], status: 'active', createdBy: 'a', createdAt: 1,
};

test('引号内的代转达在登记发话人与委托后可办，引述后第一人称归发话人', () => {
    const text = '小钟托我说“去程别进静音车厢”，我自己返程靠过道';
    const analysis = interpret(text, basePolicy, context, registry);
    const relay = analysis.decisions.find(d => d.key === 'quiet/zhong/out');
    assert.equal(relay?.status, 'usable');
    assert.equal(relay?.bases[0].chain?.quoted, true);
    assert.equal(relay?.bases[0].chain?.originator, 'zhong');
    const self = analysis.decisions.find(d => d.key === 'aisle/leader/back');
    assert.equal(self?.bases[0].kind, 'self');
});

test('未登记发话人时引号内容依旧仅供参考、不形成判读', () => {
    const legacy = { travelers: context.travelers, legs: context.legs };
    const analysis = interpret('小钟托我说“去程别进静音车厢”', basePolicy, legacy);
    assert.equal(analysis.decisions.length, 0);
    assert.ok(analysis.candidates.every(c => c.source === 'context' || c.tier !== 'primary'));
});
