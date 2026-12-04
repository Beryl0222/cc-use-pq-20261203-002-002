import {
    sortedUnique, type Candidate, type Context, type Evidence, type Span, type SpeechChain,
    type Verification, type VerificationCode,
} from '../types.js';
import { source, type Normalized } from '../language/normalization.js';
import { effectiveTokens, quoted, type Clause } from '../language/clauses.js';
import { unresolvedPerson, type Token } from '../language/lexicon.js';

type PersonToken = Token & { kind: 'traveler' | 'pronoun'; id: string };

function isPerson(token: Token): token is PersonToken {
    return token.kind === 'traveler' || token.kind === 'pronoun';
}

function isTraveler(token: PersonToken): token is PersonToken & { kind: 'traveler' } {
    return token.kind === 'traveler';
}

function people(clause: Clause): PersonToken[] {
    return effectiveTokens(clause).filter(isPerson);
}

function reportConnector(clause: Clause): Token | undefined {
    return effectiveTokens(clause).find(token => token.kind === 'connector' && token.term.kind === 'report');
}

function registered(context: Context, id: string | undefined): boolean {
    return Boolean(id && id !== unresolvedPerson && context.travelers.some(person => person.id === id));
}

/**
 * 解析一条候选的发话来源，区分直接说话的人（speaker）、
 * 真正提出意向的人（originator）和中间转达人（relayers）。
 */
export function attribute(
    document: Normalized,
    clause: Clause,
    candidate: Candidate,
    context: Context,
): { chain: SpeechChain; blocking: VerificationCode[]; unresolvedText?: string } {
    const blocking: VerificationCode[] = [];
    const speaker = context.speaker;
    const topicToken = candidate.findings.find(finding => finding.kind === 'topic')?.evidence;
    const isQuoted = topicToken ? quoted(clause, topicToken) : false;
    const isQuestion = clause.questioned
        || effectiveTokens(clause).some(token => token.kind === 'connector' && token.term.kind === 'question-mark');
    const connector = reportConnector(clause);
    const persons = people(clause);
    const personIds = sortedUnique(persons.map(token => token.id).filter((id): id is string => Boolean(id)));
    const unresolvedToken = persons.find(token => token.id === unresolvedPerson);
    const unresolvedText = unresolvedToken ? source(document, unresolvedToken).text : undefined;
    const base: Omit<SpeechChain, 'kind'> = {
        speaker: speaker ?? '',
        relayers: [],
        unresolved: unresolvedText,
        quoted: isQuoted,
    };

    const finish = (kind: SpeechChain['kind'], originator?: string, relayers: string[] = []): SpeechChain => {
        if (unresolvedText || personIds.includes(unresolvedPerson)) {
            blocking.push('reference_unresolved');
        }
        if (!registered(context, speaker)) {
            blocking.push('party_unregistered');
        }
        if (kind === 'relay' && !registered(context, originator)) {
            blocking.push('party_unregistered');
        }
        if (kind === 'question') {
            blocking.push('question_only');
        }
        return { ...base, kind, originator, relayers: sortedUnique(relayers) };
    };

    // 没有登记外层发话人时，沿用旧的直接陈述处理，不做代办判定。
    if (!speaker) {
        return { chain: { ...base, kind: 'self', originator: speaker }, blocking };
    }

    if (isQuestion) {
        const originator = resolveOriginator(clause, context, connector, persons, speaker, isQuoted);
        return { chain: finish('question', originator), blocking, unresolvedText };
    }

    const originator = resolveOriginator(clause, context, connector, persons, speaker, isQuoted);
    if (!connector) {
        // 没有转述标志：直接陈述。句中出现的他人是该要求的归属人，本人（或发话人替本人登记的要求）按本人表达处理。
        if (originator && originator !== speaker && originator !== unresolvedPerson) {
            return { chain: finish('self', originator), blocking, unresolvedText };
        }
        return { chain: finish('self', speaker), blocking, unresolvedText };
    }

    // 转述/引述：整条链上的指代都能核定时才是代转达；存在“他/她”这类无法核定的指代时只能作为传闻。
    if (!unresolvedText && registered(context, originator) && originator !== speaker) {
        const reports = effectiveTokens(clause)
            .filter(token => token.kind === 'connector' && token.term.kind === 'report');
        const boundary = reports.at(-1) ?? connector;
        const relayers = persons
            .filter(token => (!boundary || token.end <= boundary.start)
                && token.id !== originator && token.id !== speaker)
            .map(token => token.id)
            .filter((id): id is string => Boolean(id) && id !== unresolvedPerson);
        return { chain: finish('relay', originator, relayers), blocking, unresolvedText };
    }
    return { chain: finish('hearsay', originator), blocking, unresolvedText };
}

function resolveOriginator(
    clause: Clause,
    context: Context,
    connector: Token | undefined,
    persons: PersonToken[],
    speaker: string,
    isQuoted: boolean,
): string | undefined {
    // 引述内的第一人称指提出意向的人；提出人由引述前的人名给出。
    if (isQuoted) {
        const before = connector
            ? persons.filter(token => token.end <= connector.start && token.id !== unresolvedPerson)
            : persons.filter(token => token.id !== unresolvedPerson);
        const named = before.find(token => isTraveler(token) && token.id !== speaker)
            ?? before.find(token => token.id !== speaker)
            ?? before.at(0);
        return named?.id;
    }
    if (!connector) {
        const explicit = persons.find(token => isTraveler(token) && token.id !== speaker);
        return explicit?.id ?? speaker;
    }
    // “小唐转述小钟托我说……”：以最靠近意向的转述动词为界，它前面的具名旅客是提出人，更早的名字是中转人。
    const reports = effectiveTokens(clause)
        .filter(token => token.kind === 'connector' && token.term.kind === 'report');
    const boundary = reports.at(-1) ?? connector;
    const before = persons.filter(token => (!boundary || token.end <= boundary.start) && token.id !== unresolvedPerson);
    const named = [...before].reverse().find(token => isTraveler(token) && token.id !== speaker)
        ?? [...before].reverse().find(token => token.id !== speaker);
    if (named) {
        return named.id;
    }
    // “我听说他……”“我觉得他会……”：没有可核定的提出人。
    const third = persons.find(token => token.id === unresolvedPerson);
    return third ? unresolvedPerson : undefined;
}

const verificationCopy: Record<VerificationCode, string> = {
    reference_unresolved: '转达中的人称指代无法核定到具体旅客，需要人工核实发话来源',
    party_unregistered: '发话人或意向提出人不在已登记旅客范围内，需要人工核实身份',
    delegation_missing: '找不到覆盖整条转达关系的有效委托，不能据此代办',
    scope_not_authorized: '委托未覆盖该行程或席位事项，不能据此代办',
    chain_broken: '转达链存在无法核实的中间环节，不能据此代办',
    question_only: '这只是一句询问，并不构成可办理的席位意向',
};

const codePriority: VerificationCode[] = [
    'question_only',
    'reference_unresolved',
    'party_unregistered',
    'chain_broken',
    'scope_not_authorized',
    'delegation_missing',
];

function primaryCode(codes: VerificationCode[]): VerificationCode {
    for (const code of codePriority) {
        if (codes.includes(code)) {
            return code;
        }
    }
    return codes[0];
}

let counter = 0;

export function makeVerification(
    document: Normalized,
    candidate: Candidate,
    chain: SpeechChain,
    codes: VerificationCode[],
): Verification | undefined {
    if (!codes.length) {
        return undefined;
    }
    const code = primaryCode(codes);
    const evidenceSpan: Span = chain.unresolved
        ? candidate.findings.find(finding => finding.kind === 'pronoun')?.evidence ?? candidate.clause
        : candidate.clause;
    const evidence: Evidence = source(document, evidenceSpan);
    counter += 1;
    return {
        id: ['v', candidate.id, counter].join('-'),
        code,
        detail: verificationCopy[code],
        evidence,
        clause: candidate.clause,
        topic: candidate.topic,
        travelers: candidate.travelers,
        legs: candidate.legs,
    };
}
