import { sortedUnique, type Basis, type Candidate, type Context, type SpeechChain, type VerificationCode } from '../types.js';

function uniqueCodes(codes: VerificationCode[]): VerificationCode[] {
    return sortedUnique(codes) as VerificationCode[];
}

export interface Delegation {
    id: string;
    /** 受托方：实际去留言、可被代办的人（领队）。 */
    trustee: string;
    /** 委托方：真正的旅客。 */
    principal: string;
    /** 允许代办的行程；'*' 表示全部已登记行程。 */
    legs: string[];
    /** 允许代办的席位事项；'*' 表示全部席位主题。 */
    topics: string[];
    /** 已登记的转达中转人；空数组表示只接受受托方直接转达。 */
    relayers: string[];
    note?: string;
    status: 'active' | 'revoked';
    revokedAt?: number;
    revokedReason?: string;
    createdBy: string;
    createdAt: number;
}

export interface DelegationRegistry {
    delegations: Record<string, Delegation>;
}

export function emptyRegistry(): DelegationRegistry {
    return { delegations: {} };
}

export function activeDelegations(registry: DelegationRegistry): Delegation[] {
    return Object.values(registry.delegations).filter(item => item.status === 'active');
}

function coversTopic(delegation: Delegation, topic: string): boolean {
    return delegation.topics.includes('*') || delegation.topics.includes(topic);
}

function coversLeg(delegation: Delegation, leg: string): boolean {
    return delegation.legs.includes('*') || delegation.legs.includes(leg);
}

/**
 * 判定一条代转达是否落在同一项授权内：受托方、委托方、全部中转人，
 * 以及该行程与席位事项都必须被同一条委托覆盖。缺任一环即不成立。
 */
export function authorizingDelegations(
    registry: DelegationRegistry,
    chain: SpeechChain,
    topic: string,
    leg: string,
    context: Context,
): { matched: Delegation[]; codes: VerificationCode[] } {
    const codes: VerificationCode[] = [];
    const known = new Set(context.travelers.map(person => person.id));
    const parties = [chain.speaker, chain.originator, ...chain.relayers].filter(Boolean) as string[];
    if (parties.some(person => !known.has(person))) {
        codes.push('party_unregistered');
    }
    if (chain.unresolved || parties.length === 0) {
        codes.push('reference_unresolved');
    }
    const matched = activeDelegations(registry).filter(delegation =>
        delegation.trustee === chain.speaker
        && delegation.principal === chain.originator
        && coversTopic(delegation, topic)
        && coversLeg(delegation, leg)
        && chain.relayers.every(person => delegation.relayers.includes(person)));
    if (!matched.length) {
        // 转达关系本身存在无法核实的中间环节时，优先标记链路断裂而非笼统的缺授权。
        if (chain.relayers.some(person => !known.has(person))) {
            codes.push('chain_broken');
        }
        const scopeMatch = activeDelegations(registry).some(delegation =>
            delegation.trustee === chain.speaker && delegation.principal === chain.originator
            && chain.relayers.every(person => delegation.relayers.includes(person)));
        codes.push(scopeMatch ? 'scope_not_authorized' : 'delegation_missing');
    }
    return { matched, codes: uniqueCodes(codes) };
}

/** 为单个候选计算办理依据。无发话人登记时一律按本人直接表达处理。 */
export function evaluateBasis(
    candidate: Candidate,
    registry: DelegationRegistry,
    context: Context,
): Basis {
    const chain = candidate.attribution;
    if (!chain || chain.kind === 'self' || !context.speaker) {
        return { kind: 'self', candidateId: candidate.id, delegations: [], usable: candidate.polarity !== 'unknown', blockingCodes: [] };
    }
    if (chain.kind === 'question') {
        const codes: VerificationCode[] = ['question_only'];
        if (chain.unresolved) {
            codes.push('reference_unresolved');
        }
        if (!chain.originator || !context.travelers.some(person => person.id === chain.originator)) {
            codes.push('party_unregistered');
        }
        return {
            kind: 'hearsay', candidateId: candidate.id, delegations: [], chain, usable: false,
            blockingCodes: uniqueCodes(codes),
        };
    }
    if (chain.kind === 'hearsay') {
        const codes: VerificationCode[] = [];
        if (chain.unresolved) {
            codes.push('reference_unresolved');
        }
        const known = new Set(context.travelers.map(person => person.id));
        if (!chain.originator || !known.has(chain.originator) || !known.has(chain.speaker)) {
            codes.push('party_unregistered');
        } else {
            codes.push('delegation_missing');
        }
        return { kind: 'hearsay', candidateId: candidate.id, delegations: [], chain, usable: false, blockingCodes: uniqueCodes(codes) };
    }
    // relay：对候选覆盖的每个行程做授权判定，任一未覆盖即整条不可办。
    const legIds = candidate.legs.includes('*')
        ? (context.legs.length ? context.legs.map(item => item.id) : ['*'])
        : candidate.legs;
    const codes = new Set<VerificationCode>();
    const matched = new Set<string>();
    for (const leg of legIds) {
        const result = authorizingDelegations(registry, chain, candidate.topic, leg, context);
        result.codes.forEach(code => codes.add(code));
        result.matched.forEach(item => matched.add(item.id));
    }
    const blocking = [...codes].filter(code => code !== 'scope_not_authorized' || matched.size === 0);
    const usable = matched.size > 0 && candidate.polarity !== 'unknown'
        && !blocking.some(code => ['reference_unresolved', 'party_unregistered', 'chain_broken'].includes(code));
    return {
        kind: 'delegated',
        candidateId: candidate.id,
        delegations: [...matched].sort(),
        chain,
        usable,
        blockingCodes: usable ? [] : uniqueCodes(blocking.length ? blocking : ['delegation_missing']),
    };
}
