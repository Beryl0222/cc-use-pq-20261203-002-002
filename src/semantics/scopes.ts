import { sortedUnique, type Context } from '../types.js';
import { effectiveTokens, type Clause } from '../language/clauses.js';
import { unresolvedPerson, type Token } from '../language/lexicon.js';

interface Scope {
    ids: string[];
    tokens: Token[];
}

export interface ScopeState {
    travelers: Scope;
    legs: Scope;
}

const personKinds = new Set(['traveler', 'pronoun']);

function personId(token: Token): string {
    return 'id' in token && token.id ? token.id : '';
}

function options(tokens: Token[], kind: 'traveler' | 'leg'): Scope | undefined {
    const found = tokens.filter(token => kind === 'traveler' ? personKinds.has(token.kind) : token.kind === kind);
    return found.length ? {
        ids: sortedUnique(found.map(personId)),
        tokens: found,
    } : undefined;
}

export function defaults(context: Context): ScopeState {
    return {
        travelers: {
            ids: context.speaker ? [context.speaker]
                : context.travelers.length === 1 ? [context.travelers[0].id] : ['*'],
            tokens: [],
        },
        legs: { ids: context.legs.length === 1 ? [context.legs[0].id] : ['*'], tokens: [] },
    };
}

export function clauseScope(clause: Clause, previous: ScopeState, tokens: Token[] = effectiveTokens(clause)): ScopeState {
    return {
        travelers: options(tokens,'traveler') ?? previous.travelers,
        legs: options(tokens,'leg') ?? previous.legs,
    };
}

function local(
    text: string, kind: 'traveler' | 'leg', clause: Clause, topic: Token,
    inherited: Scope, sourceTokens: Token[],
): Scope {
    const matches = (token: Token) => kind === 'traveler' ? personKinds.has(token.kind) : token.kind === kind;
    const scoped = sourceTokens.filter(matches);
    const before = scoped.filter(token => token.end <= topic.start);
    const latest = before.at(-1);
    if (!latest) {
        // A name after a preference can be another addressee in the same sentence.
        const trailing = scoped.find(token => token.start > topic.end);
        if (trailing && /^\s*(?:给|留给|让)\s*$/u.test(text.slice(topic.end, trailing.start)) && 'id' in trailing) {
            return { ids: [personId(trailing)], tokens: [trailing] };
        }
        return inherited;
    }
    const group = [latest];
    let edge = latest.start;
    for (let index = before.length - 2; index >= 0; index -= 1) {
        const prior = before[index];
        if (!/^[\s和跟与及、]{1,5}$/u.test(text.slice(prior.end, edge))) {
            break;
        }
        group.unshift(prior);
        edge = prior.start;
    }
    return {
        ids: sortedUnique(group.map(personId)),
        tokens: group,
    };
}

export function topicScope(text: string, clause: Clause, topic: Token, inherited: ScopeState,
    sourceTokens: Token[] = effectiveTokens(clause)): ScopeState {
    return {
        travelers: local(text, 'traveler', clause, topic, inherited.travelers, sourceTokens),
        legs: local(text, 'leg', clause, topic, inherited.legs, sourceTokens),
    };
}

export function targetIds(context: Context, ids: string[], kind: 'travelers' | 'legs') {
    const unresolved = ids.filter(id => id === unresolvedPerson);
    const wildcard = ids.includes('*')
        ? (context[kind].length ? sortedUnique(context[kind].map(item => item.id)) : ['*'])
        : [];
    const concrete = ids.filter(id => id !== '*' && id !== unresolvedPerson);
    return sortedUnique([...concrete, ...wildcard, ...unresolved]);
}

export function slotKey(topic: string, traveler: string, leg: string): string {
    return [topic, traveler, leg].join('/');
}
