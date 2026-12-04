export type Polarity = 'favor' | 'avoid' | 'neutral' | 'unknown';
export type Topic = 'quiet' | 'window' | 'aisle' | 'adjacent' | 'accessible' | 'forward';
export type Strength = 'request' | 'strong' | 'flexible';
export type Tier = 'primary' | 'fallback' | 'context';
export const topics: Topic[] = ['quiet', 'window', 'aisle', 'adjacent', 'accessible', 'forward'];

export interface Span {
    start: number;
    end: number;
}

export interface Evidence extends Span {
    text: string;
}

export interface Traveler {
    id: string;
    aliases: string[];
}

export interface Leg {
    id: string;
    aliases: string[];
}

export interface Context {
    travelers: Traveler[];
    legs: Leg[];
    /** 外层发话人（留这条留言的人，例如领队）的旅客编号。 */
    speaker?: string;
}

export interface Finding {
    kind: 'topic' | 'cue' | 'condition' | 'traveler' | 'leg' | 'countermand' | 'pronoun' | 'report';
    evidence: Evidence;
}

export interface Candidate {
    id: string;
    topic: Topic;
    polarity: Polarity;
    strength: Strength;
    tier: Tier;
    travelers: string[];
    legs: string[];
    clause: Evidence;
    findings: Finding[];
    source: 'direct' | 'context';
    reason?: string;
    attribution?: SpeechChain;
}

/**
 * 一条意向的发话来源。
 * - self：旅客本人直接表达
 * - relay：可在登记旅客中定位完整转达链的代转达
 * - hearsay：间接传闻，来源或指代无法核定
 * - question：只是发问，并非意向
 */
export type AttributionKind = 'self' | 'relay' | 'hearsay' | 'question';

export interface SpeechChain {
    kind: AttributionKind;
    /** 直接说话的人（外层发话人）。 */
    speaker: string;
    /** 真正提出意向的人；传闻无法核定时缺省。 */
    originator?: string;
    /** 中间转达人，按转达顺序排列。 */
    relayers: string[];
    /** 无法核定的指代表述，例如“他”。 */
    unresolved?: string;
    /** 意向是否出现在引号内。 */
    quoted: boolean;
}

export type VerificationCode =
    | 'reference_unresolved'
    | 'party_unregistered'
    | 'delegation_missing'
    | 'scope_not_authorized'
    | 'chain_broken'
    | 'question_only';

export interface Verification {
    id: string;
    code: VerificationCode;
    detail: string;
    evidence: Evidence;
    clause: Evidence;
    topic?: Topic;
    travelers: string[];
    legs: string[];
}

export type BasisKind = 'self' | 'delegated' | 'hearsay';

export interface Basis {
    kind: BasisKind;
    candidateId: string;
    /** 支撑该代转达的委托编号。 */
    delegations: string[];
    chain?: SpeechChain;
    usable: boolean;
    blockingCodes: VerificationCode[];
}

export interface Decision {
    key: string;
    topic: Topic;
    traveler: string;
    leg: string;
    primary?: Candidate;
    fallback: Candidate[];
    alternatives: Candidate[];
    status: 'usable' | 'review';
    reason?: string;
    /** 每个候选可作为何种办理依据，及是否已被委托覆盖。 */
    bases: Basis[];
    /** 关联的核实待办。 */
    verifications: Verification[];
}

export interface Analysis {
    policyVersion: string;
    candidates: Candidate[];
    decisions: Decision[];
    notices: Notice[];
    verifications: Verification[];
}

export interface Notice {
    code: string;
    detail: string;
    evidence?: Evidence;
}

export class Problem extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message);
    }
}

export function invalid(code: string, message: string): never {
    throw new Problem(422, code, message);
}

export function conflict(code: string, message: string): never {
    throw new Problem(409, code, message);
}

export function absent(code: string, message: string): never {
    throw new Problem(404, code, message);
}

export function compareStrings(a: string, b: string) {
    return a < b ? -1 : a > b ? 1 : 0;
}

export function own<T>(record: Record<string, T>, key: string): T | undefined {
    return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function sortedUnique(values: string[]): string[] {
    return [...new Set(values)].sort(compareStrings);
}
