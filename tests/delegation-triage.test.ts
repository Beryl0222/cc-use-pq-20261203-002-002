import test from 'node:test';
import assert from 'node:assert/strict';
import { basePolicy } from '../src/language/policy.js';
import { interpret } from '../src/semantics/interpret.js';
import { triage, summarizeTriage } from '../src/semantics/triage.js';
import { coverageReport } from '../src/semantics/coverage.js';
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

test('triage 把转达核实待办纳入澄清阶段并可被处理记录消除', () => {
    const text = '小钟托我说去程别进静音车厢。小钟的同事觉得他会选靠窗。';
    const analysis = interpret(text, basePolicy, context, registry);
    const before = triage(analysis, context);
    assert.equal(before.phase, 'clarify');
    assert.equal(before.verifications.length, 1);
    assert.equal(before.actionable, 1);
    const after = triage(analysis, context, [], analysis.verifications.map(v => v.id));
    assert.equal(after.phase, 'ready');
});

test('批量汇总与覆盖报告在带发话人留言上不报错且统计自洽', () => {
    const docs = [
        { id: 'a', text: '小钟托我说去程别进静音车厢', context },
        { id: 'b', text: '您好', context },
    ];
    const rows = docs.map(item => ({
        id: item.id,
        disposition: triage(interpret(item.text, basePolicy, item.context, registry), item.context),
    }));
    const summary = summarizeTriage(rows);
    assert.equal(summary.totals.ready + summary.totals.clarify + summary.totals.empty, 2);
    const coverage = coverageReport(basePolicy, docs);
    assert.ok(coverage.totalGaps >= 0);
});

test('无发话人的旧留言不产生任何代办字段外的行为变化', () => {
    const legacy = { travelers: context.travelers, legs: context.legs };
    const analysis = interpret('客服说想要静音席。希望靠窗。', basePolicy, legacy);
    assert.equal(analysis.verifications.length, 0);
    assert.ok(analysis.candidates.some(c => c.source === 'context'));
    assert.ok(analysis.decisions.every(d => d.bases.every(b => b.kind === 'self')));
});
