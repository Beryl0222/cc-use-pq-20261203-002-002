import { absent, conflict, invalid, own, sortedUnique, type Analysis, type Basis, type Candidate, type Context, type Evidence, type Polarity, type Verification } from '../types.js';
import { interpret } from '../semantics/interpret.js';
import { validateEvidence } from '../language/normalization.js';
import type { Policy } from '../language/policy.js';
import { activeDelegations, evaluateBasis, type Delegation, type DelegationRegistry } from '../semantics/delegation.js';

export interface Revision {
    number: number;
    text: string;
    context: Context;
    analysis: Analysis;
    addedBy: string;
    reviews: Review[];
    verifications: VerificationRecord[];
}

export interface Review {
    key: string;
    action: 'confirm' | 'dismiss';
    candidate?: string;
    polarity?: Exclude<Polarity,'unknown'>;
    evidence?: Evidence;
    reason: string;
    actor: string;
    revision: number;
}

/** 人工核实待办的处理记录。 */
export interface VerificationRecord {
    id: string;
    action: 'verified' | 'dismissed';
    candidate: string;
    reason: string;
    actor: string;
    revision: number;
    delegationIds: string[];
}

export interface DeskCase {
    id: string;
    revisions: Revision[];
    deliveries: Handoff[];
}

export interface BasisSnapshot {
    kind: 'self' | 'delegated' | 'hearsay';
    candidateId: string;
    delegations: string[];
    delegationSnapshot?: Delegation[];
    chain?: Candidate['attribution'];
}

export interface HandoffLine {
    topic: string;
    traveler: string;
    leg: string;
    polarity: Polarity;
    strength: string;
    evidence: Evidence[];
    conditional: { polarity: Polarity; evidence: Evidence[] }[];
    reviewed: boolean;
    basis: BasisSnapshot;
    /** 该行当前是否仍可办理；撤销委托后未签收交接会被停用。 */
    active: boolean;
    stoppedReason?: string;
}

export interface Handoff {
    id: string;
    revision: number;
    policyVersion: string;
    reviewer: string;
    lines: HandoffLine[];
    dismissed: string[];
    nonBinding: boolean;
    state: 'pending' | 'acknowledged' | 'stopped';
    acknowledgedAt?: number;
    acknowledgedBy?: string;
    stoppedAt?: number;
    stoppedReason?: string;
}

export function caseById(cases: Record<string,DeskCase>, id: string) {
    return own(cases,id) ?? absent('case_missing','找不到该工单');
}

export function current(record: DeskCase, expected?: number): Revision {
    const result = record.revisions.at(-1)!;
    if (expected !== undefined && result.number !== expected) {
        conflict('revision_changed','来件已被更新，请重新读取分析和原文');
    }
    return result;
}

export function addRevision(record: DeskCase, text: string, context: Context, policy: Policy,
    registry: DelegationRegistry, by: string) {
    const next: Revision = {
        number: (record.revisions.at(-1)?.number ?? 0) + 1,
        text,
        context,
        analysis: interpret(text,policy,context,registry),
        addedBy: by,
        reviews: [],
        verifications: [],
    };
    record.revisions.push(next);
    return next;
}

interface ReviewInput {
    key: string;
    action: Review['action'];
    candidate?: string;
    polarity?: Exclude<Polarity,'unknown'>;
    evidence?: Evidence;
    reason: string;
}

export function review(revision: Revision, input: ReviewInput, actor: string, registry: DelegationRegistry) {
    const decision = revision.analysis.decisions.find(item => item.key === input.key);
    if (!decision) {
        absent('decision_missing','当前版本没有这项判读');
    }
    const candidateIds = new Set([decision.primary,...decision.fallback,...decision.alternatives]
        .flatMap(item => item ? [item.id] : []));
    if (input.action === 'confirm') {
        if (!input.candidate || !candidateIds.has(input.candidate) || !input.polarity || !input.evidence
            || !validateEvidence(revision.text,input.evidence)) {
            invalid('review_basis','确认须选择当前判读的具体候选，并定位准确原文');
        }
        const selected = revision.analysis.candidates.find(item => item.id === input.candidate)!;
        const anchored = selected.findings.some(f => f.kind === 'topic'
            && f.evidence.start >= input.evidence!.start && f.evidence.end <= input.evidence!.end);
        if (!anchored || selected.tier !== 'primary' || selected.source !== 'direct') {
            invalid('unrelated_evidence','确认依据须覆盖所选原始要求，且不能选引述或备选条件');
        }
        // 即使人工确认了文字，代转达仍须落在有效委托内，不能因确认发话而越权代办。
        const basis = decision.bases.find(item => item.candidateId === input.candidate);
        if (selected.attribution?.kind === 'relay' && (!basis || !basis.usable)) {
            invalid('delegation_required','已确认发话来源，但该代转达不在有效委托范围内，不能代办');
        }
    } else if (input.candidate || input.polarity || input.evidence) {
        invalid('dismiss_basis','忽略该项时只保存处理理由');
    }
    const saved = { ...input, actor, revision: revision.number };
    revision.reviews.push(saved);
    return saved;
}

interface VerificationInput {
    id: string;
    action: 'verified' | 'dismissed';
    candidate: string;
    reason: string;
}

/**
 * 人工核定发话来源。核实时仍须重新核对委托权限：
 * 确认了文字不等于获得了代办授权。
 */
export function resolveVerification(revision: Revision, input: VerificationInput,
    actor: string, registry: DelegationRegistry): VerificationRecord {
    const item = revision.analysis.verifications.find(value => value.id === input.id);
    if (!item) {
        absent('verification_missing','找不到这条核实待办');
    }
    if (revision.verifications.some(done => done.id === input.id)) {
        conflict('verification_done','该核实待办已经处理');
    }
    const candidate = revision.analysis.candidates.find(value => value.id === input.candidate);
    if (!candidate || !candidate.attribution) {
        invalid('verification_candidate','核实须引用产生待办的原始候选');
    }
    let delegationIds: string[] = [];
    if (input.action === 'verified') {
        const basis = evaluateBasis(candidate, registry, revision.context);
        if (candidate.attribution.kind === 'relay') {
            if (!basis.usable) {
                invalid('delegation_required','发话来源已确认，但缺少覆盖该行程与席位事项的有效委托，不能代办');
            }
            delegationIds = basis.delegations;
        } else if (candidate.attribution.kind !== 'self') {
            invalid('verification_not_actionable','传闻或询问在核定为本人或有效委托前不能作为办理依据');
        }
    }
    const saved: VerificationRecord = {
        id: input.id,
        action: input.action,
        candidate: input.candidate,
        reason: input.reason,
        actor,
        revision: revision.number,
        delegationIds: sortedUnique(delegationIds),
    };
    revision.verifications.push(saved);
    return saved;
}

function citations(candidate: Candidate): Evidence[] {
    const entries = new Map<string,Evidence>();
    for (const { evidence } of candidate.findings) {
        entries.set(evidence.start + ':' + evidence.end,evidence);
    }
    return [...entries.values()].sort((a,b) => a.start - b.start || a.end - b.end);
}

function pendingReviews(revision: Revision) {
    const latest = new Map(revision.reviews.map(item => [item.key,item]));
    return revision.analysis.decisions.filter(item => item.status === 'review' && !latest.has(item.key)).map(item => item.key);
}

function pendingVerifications(revision: Revision) {
    const done = new Set(revision.verifications.map(item => item.id));
    return revision.analysis.verifications.filter(item => !done.has(item.id));
}

export function openReview(revision: Revision) {
    const done = new Map(revision.reviews.map(item => [item.key,item]));
    return {
        revision: revision.number,
        waiting: pendingReviews(revision),
        completed: [...done.values()],
        verifications: {
            waiting: pendingVerifications(revision),
            completed: revision.verifications,
        },
        notices: revision.analysis.notices,
    };
}

function snapshotDelegations(registry: DelegationRegistry, ids: string[]): Delegation[] {
    return ids.map(id => registry.delegations[id]).filter(Boolean).map(item => structuredClone(item));
}

export function handoff(record: DeskCase, expected: number, id: string, actor: string, registry: DelegationRegistry) {
    const revision = current(record,expected);
    if (record.deliveries.some(p => p.id === id)) {
        conflict('handoff_exists','此交接编号已经使用');
    }
    if (revision.analysis.notices.some(item => ['unclosed_quote','replacement_unbound','condition_unbound'].includes(item.code))) {
        conflict('unresolved_text','留言中存在未定位的引述、更改或备选条件，需要先更新工单文字');
    }
    const waiting = pendingReviews(revision);
    if (waiting.length) {
        conflict('review_pending','存在尚未确认的席位表达：' + waiting.join(', '));
    }
    const openVerifications = pendingVerifications(revision);
    if (openVerifications.length) {
        conflict('verification_pending','存在尚未核实的转达或传闻：' + openVerifications.map(item => item.id).join(', '));
    }

    const lines: HandoffLine[] = [];
    const dismissed: string[] = [];
    const latest = new Map(revision.reviews.map(item => [item.key,item]));
    const verifiedCandidates = new Map(revision.verifications
        .filter(item => item.action === 'verified').map(item => [item.candidate,item]));
    for (const decision of revision.analysis.decisions) {
        const previous = latest.get(decision.key);
        if (previous?.action === 'dismiss') {
            dismissed.push(decision.key);
            continue;
        }
        const candidate = previous?.candidate
            ? revision.analysis.candidates.find(item => item.id === previous.candidate) : decision.primary;
        if (!candidate || (!previous && candidate.polarity === 'unknown')) {
            conflict('unexpected_review','该偏好还没有可用的办理依据');
        }
        const basis = decision.bases.find(item => item.candidateId === candidate.id)
            ?? evaluateBasis(candidate, registry, revision.context);
        if (!basis.usable && !verifiedCandidates.has(candidate.id)) {
            conflict('basis_unavailable','该意向缺少可独立成立的本人或有效委托依据，不能交接：' + decision.key);
        }
        const delegationIds = sortedUnique([...basis.delegations,
            ...(verifiedCandidates.get(candidate.id)?.delegationIds ?? [])]);
        lines.push({
            topic: decision.topic,
            traveler: decision.traveler,
            leg: decision.leg,
            polarity: previous?.polarity ?? candidate.polarity,
            strength: candidate.strength,
            evidence: previous?.evidence ? [previous.evidence] : citations(candidate),
            conditional: decision.fallback.filter(item => item.polarity !== 'unknown')
                .map(item => ({ polarity: item.polarity, evidence: citations(item) })),
            reviewed: Boolean(previous),
            basis: {
                kind: basis.kind,
                candidateId: candidate.id,
                delegations: delegationIds,
                delegationSnapshot: snapshotDelegations(registry, delegationIds),
                chain: candidate.attribution,
            },
            active: true,
        });
    }
    const sides = new Map<string,Set<string>>();
    for (const line of lines.filter(item => item.polarity === 'favor' && ['window','aisle'].includes(item.topic))) {
        const slot = line.traveler + '/' + line.leg;
        const used = sides.get(slot) ?? new Set();
        used.add(line.topic);
        if (used.size > 1) {
            conflict('exclusive_seat','同一旅客同段不能同时确认靠窗与靠过道');
        }
        sides.set(slot,used);
    }
    const result: Handoff = {
        id,revision:revision.number,policyVersion:revision.analysis.policyVersion,
        reviewer:actor,lines,dismissed,nonBinding:true,state:'pending',
    };
    record.deliveries.push(result);
    return result;
}

/** 订座人员签收交接。已签收的交接不再受委托撤销影响，依据快照仍可追溯。 */
export function acknowledge(record: DeskCase, handoffId: string, actor: string): Handoff {
    const delivery = record.deliveries.find(item => item.id === handoffId)
        ?? absent('handoff_missing','找不到该交接版本');
    if (delivery.state === 'acknowledged') {
        conflict('handoff_closed','该交接已经签收');
    }
    if (delivery.state === 'stopped') {
        conflict('handoff_stopped','该交接已停用，不能签收');
    }
    delivery.state = 'acknowledged';
    delivery.acknowledgedAt = Date.now();
    delivery.acknowledgedBy = actor;
    return delivery;
}

/**
 * 撤销一项委托后的处理：只停用实际依赖该委托、且尚未签收的交接行；
 * 本人依据、其它委托依据或已签收交接不受影响。返回受影响的交接。
 */
export function applyRevocation(record: DeskCase, delegationId: string, reason: string): Handoff[] {
    const affected: Handoff[] = [];
    for (const delivery of record.deliveries) {
        if (delivery.state !== 'pending') {
            continue;
        }
        let changed = false;
        for (const line of delivery.lines) {
            if (!line.active || !line.basis.delegations.includes(delegationId)) {
                continue;
            }
            // 还有可独立成立的本人依据或其它有效委托依据时，本行继续可办。
            if (line.basis.kind === 'self' || line.basis.delegations.some(id => id !== delegationId)) {
                line.basis.delegations = line.basis.delegations.filter(id => id !== delegationId);
                line.basis.delegationSnapshot = line.basis.delegationSnapshot?.filter(item => item.id !== delegationId);
                continue;
            }
            line.active = false;
            line.stoppedReason = reason;
            changed = true;
        }
        if (changed) {
            const remaining = delivery.lines.filter(line => line.active);
            delivery.state = remaining.length ? 'pending' : 'stopped';
            if (!remaining.length) {
                delivery.stoppedAt = Date.now();
                delivery.stoppedReason = reason;
            }
            affected.push(delivery);
        }
    }
    return affected;
}

/** 重新打开工单时，汇总当前仍可办理与已停用的范围。 */
export function openCaseView(record: DeskCase, registry: DelegationRegistry) {
    const revision = current(record);
    const activeDelegationIds = new Set(activeDelegations(registry).map(item => item.id));
    const deliveries = record.deliveries.map(delivery => ({
        id: delivery.id,
        revision: delivery.revision,
        state: delivery.state,
        activeLines: delivery.lines.filter(line => line.active).map(line => ({
            key: [line.topic,line.traveler,line.leg].join('/'),
            basis: line.basis.kind,
            delegations: line.basis.delegations.filter(id => activeDelegationIds.has(id)),
        })),
        stoppedLines: delivery.lines.filter(line => !line.active).map(line => ({
            key: [line.topic,line.traveler,line.leg].join('/'),
            reason: line.stoppedReason,
        })),
    }));
    return {
        revision: revision.number,
        waitingReviews: pendingReviews(revision),
        waitingVerifications: pendingVerifications(revision).map(item => ({ id: item.id, code: item.code, detail: item.detail })),
        deliveries,
    };
}
