import { compareStrings, type Analysis, type Basis, type Candidate, type Context, type Decision, type Finding, type Notice, type Verification } from '../types.js';
import { normalize, source, type Normalized } from '../language/normalization.js';
import { compile, unresolvedPerson, type Token } from '../language/lexicon.js';
import { effectiveTokens, quoted, split, type Clause } from '../language/clauses.js';
import type { Policy } from '../language/policy.js';
import { inferSignal } from './cues.js';
import { clauseScope, defaults, slotKey, targetIds, topicScope, type ScopeState } from './scopes.js';
import { attribute, makeVerification } from './attribution.js';
import { evaluateBasis, type DelegationRegistry, emptyRegistry } from './delegation.js';

interface Built {
    record: Candidate;
    replacement: boolean;
}

function find(kind: Finding['kind'], original: Normalized, token: Token): Finding {
    return { kind, evidence: source(original, token) };
}

function firstConnector(tokens: Token[], kind: string) {
    return tokens.find(token => token.kind === 'connector' && token.term.kind === kind);
}

function build(document: Normalized, clause: Clause, policy: Policy, scopes: ScopeState,
    context: Context, speakerMode: boolean, continued?: Token):
    { items: Built[]; nextCondition?: Token; nextScope: ScopeState; notices: Notice[] } {
    const tokens = effectiveTokens(clause);
    const clauseText = source(document, clause);
    const topics = clause.tokens.filter((token): token is Extract<Token,{kind:'topic'}> => token.kind === 'topic');
    const report = firstConnector(tokens, 'report');
    const fallback = firstConnector(tokens, 'fallback');
    const countermand = firstConnector(tokens, 'replace');
    const items: Built[] = [];
    // 引述内的席位词也要读到引述内的行程与态度，因此信号推断和范围计算使用全部分句词元。
    const allTokens = clause.tokens;
    for (const topic of topics) {
        const scope = topicScope(document.text, clause, topic, scopes, allTokens);
        const insideQuote = quoted(clause, topic);
        const reported = Boolean(report && report.end <= topic.start);
        // 登记了发话人后，转述/引述仍参与代办判定；否则保留旧的“仅供参考”语义。
        const referenceOnly = !speakerMode && (insideQuote || reported);
        const applicability = fallback && fallback.end <= topic.start ? fallback : continued;
        const replacement = !referenceOnly && !applicability && Boolean(countermand && countermand.end <= topic.start);
        const signal = inferSignal(document.text, clause, topic, allTokens, policy);
        const links = [
            find('topic', document, topic),
            ...scope.travelers.tokens.map(token => find(token.kind === 'pronoun' ? 'pronoun' : 'traveler', document, token)),
            ...scope.legs.tokens.map(token => find('leg',document,token)),
            ...(signal.cue ? [find('cue',document,signal.cue)] : []),
            ...signal.modifiers.map(token => find('cue',document,token)),
            ...(applicability ? [find('condition',document,applicability)] : []),
            ...(replacement && countermand ? [find('countermand',document,countermand)] : []),
            ...(report ? [find('report',document,report)] : []),
        ];
        const record: Candidate = {
            id: ['c',clause.ordinal,topic.start].join('-'),
            topic: topic.term.topic,
            polarity: referenceOnly ? 'unknown' : signal.polarity,
            strength: signal.strength,
            tier: referenceOnly ? 'context' : applicability ? 'fallback' : 'primary',
            travelers: scope.travelers.ids,
            legs: scope.legs.ids,
            clause: clauseText,
            findings: links,
            source: referenceOnly ? 'context' : 'direct',
            reason: referenceOnly ? 'reported_or_quoted' : signal.reason,
        };
        if (speakerMode) {
            record.attribution = attribute(document, clause, record, context).chain;
        }
        items.push({ record, replacement });
    }
    const notices: Notice[] = [];
    if (clause.unfinishedQuote) {
        notices.push({ code: 'unclosed_quote', detail: '有未结束的引述，无法判定从哪里转回本人的话', evidence: clauseText });
    }
    if (countermand && !items.some(item => item.record.tier === 'primary')) {
        notices.push({ code: 'replacement_unbound', detail: '提到更改，但没有可定位的席位要求', evidence: clauseText });
    }
    return {
        items,
        notices,
        nextCondition: fallback && !topics.some(topic => topic.start >= fallback.end && !quoted(clause,topic))
            ? fallback : !topics.length ? continued : undefined,
        nextScope: report ? scopes : clauseScope(clause, scopes),
    };
}

export function interpret(original: string, policy: Policy, context: Context,
    registry: DelegationRegistry = emptyRegistry()): Analysis {
    const document = normalize(original);
    const tokens = compile(policy,context).scan(document.text);
    const clauses = split(document.text,tokens);
    const speakerMode = Boolean(context.speaker);
    const processed: Built[] = [];
    const notices: Notice[] = [];
    let scopes = defaults(context);
    let block = -1;
    let pending: Token | undefined;
    for (const clause of clauses) {
        if (clause.block !== block) {
            scopes = defaults(context);
            pending = undefined;
        }
        const result = build(document,clause,policy,scopes,context,speakerMode,pending);
        scopes = result.nextScope;
        pending = result.nextCondition;
        block = clause.block;
        processed.push(...result.items);
        notices.push(...result.notices);
    }
    if (pending) {
        notices.push({ code: 'condition_unbound', detail: '留言提到备选条件，但后面没有具体要求', evidence: source(document,pending) });
    }
    const verifications: Verification[] = [];
    const decisions = decide(processed,context,registry,document,verifications);
    if (!decisions.length && !verifications.length) {
        notices.push({ code: 'no_direct_preference', detail: '未找到能够直接交给订座人员的席位表达' });
    }
    return {
        policyVersion: policy.version,
        candidates: processed.map(item => item.record),
        decisions,
        notices,
        verifications,
    };
}

const weights = { flexible: 0, request: 1, strong: 2 };

interface Group {
    traveler: string;
    leg: string;
    items: Built[];
}

/** 本人明确表达覆盖同一事项此前已认领的代转达，但不动本人未提及的授权范围。 */
function splitBySelfOverride(group: Group): { effective: Built[]; overridden: Built[] } {
    let lastSelf = -1;
    group.items.forEach((item, index) => {
        const kind = item.record.attribution?.kind;
        if (kind === 'self' && item.record.polarity !== 'unknown') {
            lastSelf = index;
        }
    });
    if (lastSelf <= 0) {
        return { effective: group.items, overridden: [] };
    }
    return {
        effective: group.items.filter((item, index) => index >= lastSelf || item.record.attribution?.kind === 'self'),
        overridden: group.items.filter((item, index) => index < lastSelf && item.record.attribution?.kind !== 'self'),
    };
}

function choose(group: Group, key: string, registry: DelegationRegistry, context: Context,
    verifications: Verification[], document: Normalized): Decision {
    const split = splitBySelfOverride(group);
    const effective = split.effective;
    const fallback = effective.map(item => item.record).filter(c => c.tier === 'fallback');
    const primary = effective.filter(item => item.record.tier === 'primary');
    const lastReplace = primary.reduce((last, item, index) =>
        item.replacement && item.record.polarity !== 'unknown' ? index : last, -1);
    const eligible = primary.slice(Math.max(lastReplace,0)).map(item => item.record);
    const exact = eligible.filter(candidate => candidate.polarity !== 'unknown');
    const polarity = new Set(exact.map(c => c.polarity));
    const winner = exact.sort((a,b) => weights[b.strength] - weights[a.strength] || a.clause.start - b.clause.start)[0];
    const reason = eligible.some(c => c.polarity === 'unknown') ? 'unclear_primary'
        : polarity.size > 1 ? 'contradiction' : !winner ? 'fallback_without_primary'
        : fallback.some(candidate => candidate.polarity === 'unknown') ? 'unclear_fallback' : undefined;

    const bases: Basis[] = [];
    const linked: Verification[] = [];
    for (const candidate of [...eligible, ...fallback, ...split.overridden.map(item => item.record)]) {
        const basis = evaluateBasis(candidate, registry, context);
        bases.push(basis);
        if (candidate.attribution && !basis.usable && basis.blockingCodes.length) {
            const verification = makeVerification(document, candidate, candidate.attribution, basis.blockingCodes);
            if (verification && !verifications.some(item => item.id === verification.id)) {
                linked.push(verification);
                verifications.push(verification);
            }
        }
    }
    const usableBases = bases.filter(basis => basis.usable);
    const winnerUsable = winner ? usableBases.some(b => b.candidateId === winner.id) : false;
    const delegationReason = !reason && winner && !winnerUsable
        ? (winner.attribution?.kind === 'question' ? 'question_only'
            : winner.attribution?.unresolved ? 'reference_unresolved'
            : winner.attribution ? 'delegation_missing' : undefined)
        : undefined;
    const statusReason = reason ?? delegationReason;
    const record = effective[0].record;
    const overriddenRecords = split.overridden.map(item => item.record);
    return {
        key,
        topic: record.topic,
        traveler: group.traveler,
        leg: group.leg,
        primary: statusReason ? undefined : (winnerUsable ? winner : undefined),
        fallback,
        alternatives: [
            ...eligible.filter(item => statusReason || item !== winner),
            ...overriddenRecords,
        ],
        status: statusReason ? 'review' : 'usable',
        reason: statusReason,
        bases,
        verifications: linked,
    };
}

function decide(processed: Built[], context: Context, registry: DelegationRegistry,
    document: Normalized, verifications: Verification[]): Decision[] {
    const groups = new Map<string,Group>();
    for (const item of processed.filter(item => item.record.tier !== 'context')) {
        const value = item.record;
        // 询问、无法核定指代的候选不形成具体旅客的判读，只保留核实待办。
        if (value.attribution?.kind === 'question' || value.travelers.includes(unresolvedPerson)) {
            const basis = evaluateBasis(value, registry, context);
            if (value.attribution && basis.blockingCodes.length) {
                const verification = makeVerification(document, value, value.attribution, basis.blockingCodes);
                if (verification && !verifications.some(existing => existing.id === verification.id)) {
                    verifications.push(verification);
                }
            }
            continue;
        }
        for (const traveler of targetIds(context,value.travelers,'travelers')) {
            for (const leg of targetIds(context,value.legs,'legs')) {
                const key = slotKey(value.topic,traveler,leg);
                const group = groups.get(key) ?? { traveler,leg,items: [] };
                group.items.push(item);
                groups.set(key,group);
            }
        }
    }
    const decisions = [...groups.entries()].map(([key,group]) =>
        choose(group,key,registry,context,verifications,document))
        .sort((a,b) => compareStrings(a.key,b.key));
    const indexed = new Map(decisions.map(value => [value.key,value]));
    for (const first of decisions.filter(d => d.topic === 'window' && d.primary?.polarity === 'favor')) {
        const other = indexed.get(slotKey('aisle',first.traveler,first.leg));
        if (other?.primary?.polarity === 'favor') {
            for (const item of [first,other]) {
                item.alternatives.push(item.primary!);
                delete item.primary;
                item.status = 'review';
                item.reason = 'exclusive_seat';
            }
        }
    }
    return decisions;
}
