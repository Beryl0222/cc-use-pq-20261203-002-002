import { absent, conflict, own, type Context } from '../types.js';
import type { Delegation, DelegationRegistry } from '../semantics/delegation.js';
import { applyRevocation, type DeskCase } from './cases.js';

export interface DelegationInput {
    id: string;
    trustee: string;
    principal: string;
    legs: string[];
    topics: string[];
    relayers: string[];
    note?: string;
}

export function registerDelegation(registry: DelegationRegistry, input: DelegationInput,
    actor: string, now: number): Delegation {
    if (own(registry.delegations, input.id)) {
        conflict('delegation_exists','该委托编号已经登记');
    }
    const record: Delegation = {
        id: input.id,
        trustee: input.trustee,
        principal: input.principal,
        legs: input.legs,
        topics: input.topics,
        relayers: input.relayers,
        note: input.note,
        status: 'active',
        createdBy: actor,
        createdAt: now,
    };
    registry.delegations[record.id] = record;
    return record;
}

export interface RevocationEffect {
    delegation: Delegation;
    stopped: { caseId: string; handoffId: string; stoppedLines: string[]; stillActive: string[] }[];
}

/**
 * 撤销委托。已完成（签收）的交接保留依据快照；未签收且实际依赖该委托的交接被停用，
 * 除非同一意向还有可独立成立的本人依据或其它有效委托依据。
 */
export function revokeDelegation(registry: DelegationRegistry, cases: Record<string, DeskCase>,
    id: string, reason: string, now: number): RevocationEffect {
    const delegation = own(registry.delegations, id) ?? absent('delegation_missing','找不到这项委托');
    if (delegation.status === 'revoked') {
        conflict('delegation_revoked','该委托已经撤销');
    }
    delegation.status = 'revoked';
    delegation.revokedAt = now;
    delegation.revokedReason = reason;
    const stopped: RevocationEffect['stopped'] = [];
    for (const [caseId, record] of Object.entries(cases)) {
        const affected = applyRevocation(record, id, reason);
        for (const delivery of affected) {
            stopped.push({
                caseId,
                handoffId: delivery.id,
                stoppedLines: delivery.lines.filter(line => !line.active)
                    .filter(line => line.basis.delegations.length === 0 || line.stoppedReason === reason)
                    .map(line => [line.topic, line.traveler, line.leg].join('/')),
                stillActive: delivery.lines.filter(line => line.active)
                    .map(line => [line.topic, line.traveler, line.leg].join('/')),
            });
        }
    }
    return { delegation, stopped };
}

export function listDelegations(registry: DelegationRegistry, context?: Context) {
    return Object.values(registry.delegations)
        .filter(item => !context || context.travelers.some(person =>
            person.id === item.trustee || person.id === item.principal))
        .map(item => structuredClone(item));
}
