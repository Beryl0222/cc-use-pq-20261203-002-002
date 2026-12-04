import assert from 'node:assert/strict';
import test from 'node:test';
import { basePolicy } from '../src/language/policy.js';
import { interpret } from '../src/semantics/interpret.js';
import { emptyRegistry, type DelegationRegistry } from '../src/semantics/delegation.js';
import { triage } from '../src/semantics/triage.js';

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

function registry(...rows: Array<[string, string, string[], string[], string[]?]>): DelegationRegistry {
    const result = emptyRegistry();
    rows.forEach(([id, principal, legs, topics, relayers = []], index) => {
        result.delegations[id] = {
            id, trustee: 'leader', principal, legs, topics, relayers,
            status: 'active', createdBy: 'agent', createdAt: index + 1,
        };
    });
    return result;
}

test('不登记发话人时完全沿用旧的直接陈述与引述语义', () => {
    const legacy = { travelers: context.travelers, legs: context.legs };
    const analysis = interpret('小钟去程希望靠窗。“请不要静音席”', basePolicy, legacy);
    assert.equal(analysis.verifications.length, 0);
    assert.deepEqual(analysis.decisions.map(d => d.key), ['window/zhong/out']);
    assert.equal(analysis.candidates.some(c => c.source === 'context'), true);
    assert.deepEqual(analysis.decisions[0].bases.map(b => b.kind), ['self']);
});

test('代转达落在同一项授权内才可办，缺委托只留核实待办', () => {
    const text = '小钟托我说去程别进静音车厢';
    const without = interpret(text, basePolicy, context, emptyRegistry());
    const quiet = without.decisions.find(d => d.key === 'quiet/zhong/out')!;
    assert.equal(quiet.status, 'review');
    assert.equal(quiet.reason, 'delegation_missing');
    assert.equal(without.verifications[0].code, 'delegation_missing');

    const authorized = interpret(text, basePolicy, context,
        registry(['d1', 'zhong', ['out'], ['quiet']]));
    const ok = authorized.decisions.find(d => d.key === 'quiet/zhong/out')!;
    assert.equal(ok.status, 'usable');
    assert.equal(ok.bases[0].kind, 'delegated');
    assert.deepEqual(ok.bases[0].delegations, ['d1']);
});

test('授权未覆盖的行程或席位事项区分范围不足', () => {
    const text = '小钟托我说返程别进静音车厢';
    const wrongLeg = interpret(text, basePolicy, context,
        registry(['d1', 'zhong', ['out'], ['quiet']]));
    assert.equal(wrongLeg.decisions[0].reason, 'delegation_missing');
    const wrongTopic = interpret('小钟托我说去程靠窗', basePolicy, context,
        registry(['d1', 'zhong', ['out'], ['quiet']]));
    assert.equal(wrongTopic.decisions[0].reason, 'delegation_missing');
});

test('带中转人的转达需要整条链在同一项授权内', () => {
    const text = '小唐转述小钟托我说去程别进静音车厢';
    const noRelayer = interpret(text, basePolicy, context,
        registry(['d1', 'zhong', ['out'], ['quiet']]));
    assert.equal(noRelayer.decisions[0].status, 'review');
    const withRelayer = interpret(text, basePolicy, context,
        registry(['d2', 'zhong', ['out'], ['quiet', 'window'], ['tong']]));
    const decision = withRelayer.decisions.find(d => d.key === 'quiet/zhong/out')!;
    assert.equal(decision.status, 'usable');
    assert.deepEqual(decision.bases[0].chain?.relayers, ['tong']);
});

test('指代无法核定的传闻不形成判读，只产生核实待办', () => {
    const text = '小钟的同事觉得他会选靠窗';
    const analysis = interpret(text, basePolicy, context,
        registry(['d1', 'zhong', ['*'], ['*']]));
    assert.equal(analysis.decisions.length, 0);
    assert.equal(analysis.verifications[0].code, 'reference_unresolved');
    assert.equal(analysis.verifications[0].evidence.text, '他');
    const disposition = triage(analysis, context, [], []);
    assert.equal(disposition.phase, 'clarify');
});

test('只是询问不构成意向，留下 question_only 待办', () => {
    const text = '他是不是不要静音车厢';
    const analysis = interpret(text, basePolicy, context,
        registry(['d1', 'zhong', ['*'], ['*']]));
    assert.equal(analysis.decisions.length, 0);
    assert.equal(analysis.verifications[0].code, 'question_only');
    const named = interpret('小钟是不是不要静音车厢', basePolicy, context,
        registry(['d1', 'zhong', ['*'], ['*']]));
    assert.equal(named.verifications.some(v => v.code === 'question_only'), true);
    assert.equal(named.decisions.length, 0);
});

test('引述结束后的“我”按外层发话人解释', () => {
    const text = '小钟托我说“去程别进静音车厢”，我自己返程靠过道';
    const analysis = interpret(text, basePolicy, context,
        registry(['d1', 'zhong', ['out'], ['quiet']]));
    const self = analysis.decisions.find(d => d.key === 'aisle/leader/back')!;
    assert.equal(self.status, 'usable');
    assert.equal(self.bases[0].kind, 'self');
    const relay = analysis.decisions.find(d => d.key === 'quiet/zhong/out')!;
    assert.equal(relay.bases[0].kind, 'delegated');
});

test('本人明确要求覆盖同一事项已认领的代转达，但不改授权范围', () => {
    const text = '小钟托我说去程别进静音车厢。小钟去程请不要静音车厢';
    const analysis = interpret(text, basePolicy, context,
        registry(['d1', 'zhong', ['out'], ['quiet']]));
    const decision = analysis.decisions.find(d => d.key === 'quiet/zhong/out')!;
    assert.equal(decision.status, 'usable');
    assert.equal(decision.primary?.attribution?.kind, 'self');
    // 代转达候选仍保留在 alternatives 中可追溯
    assert.ok(decision.alternatives.some(c => c.attribution?.kind === 'relay'));
});

test('撤销委托后重新解释会让依赖它的代转达回到待核实', () => {
    const text = '小钟托我说去程别进静音车厢。我自己返程靠过道';
    const live = registry(['d1', 'zhong', ['out'], ['quiet']]);
    const before = interpret(text, basePolicy, context, live);
    assert.equal(before.decisions.find(d => d.key === 'quiet/zhong/out')!.status, 'usable');
    live.delegations.d1.status = 'revoked';
    const after = interpret(text, basePolicy, context, live);
    assert.equal(after.decisions.find(d => d.key === 'quiet/zhong/out')!.status, 'review');
    // 本人要求不受影响
    assert.equal(after.decisions.find(d => d.key === 'aisle/leader/back')!.status, 'usable');
});
