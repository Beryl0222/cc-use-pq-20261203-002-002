import { compareStrings, sortedUnique, type Analysis, type Candidate, type Context, type Decision, type Evidence, type Topic } from '../types.js';

interface Question {
    code: string;
    topic: Topic;
    traveler: string;
    leg: string;
    decisions: string[];
    question: string;
    evidence: Evidence[];
}

interface Disposition {
    phase: 'ready' | 'clarify' | 'edit' | 'empty';
    questions: Question[];
    structural: Analysis['notices'];
    verifications: Analysis['verifications'];
    actionable: number;
    contextual: number;
}

const names: Record<Topic,string> = {
    quiet: '静音车厢',
    window: '靠窗',
    aisle: '靠过道',
    adjacent: '相邻座位',
    accessible: '无障碍席',
    forward: '顺行座位',
};

const editCodes = new Set(['unclosed_quote','condition_unbound','replacement_unbound']);

function language(item: Decision, candidates: Candidate[]): {code: string; question: string} {
    const name = names[item.topic];
    if (item.reason === 'exclusive_seat') {
        return { code:'seat_side',question:'这段车程需要靠窗还是靠过道？' };
    }
    if (item.reason === 'contradiction') {
        return { code:'conflicting_attitude',question:`同一段留言对${name}有两种要求，请确认最后希望怎样安排。` };
    }
    if (item.reason === 'fallback_without_primary') {
        return { code:'missing_primary',question:`留言提到用${name}作为备选，第一选择是什么？` };
    }
    if (item.reason === 'unclear_fallback') {
        return { code:'fallback_attitude',question:`第一选择没有余位时，对${name}是希望安排、希望避开，还是都可以？` };
    }
    if (item.reason === 'question_only') {
        return { code:'question_only',question:`这只是一句关于${name}的询问，需要旅客本人或有效委托给出明确意向后才能办理。` };
    }
    if (item.reason === 'reference_unresolved') {
        return { code:'reference_unresolved',question:`转达里的人称指代无法核定，需要先核实谁对${name}提出了意向。` };
    }
    if (item.reason === 'party_unregistered') {
        return { code:'party_unregistered',question:`发话人或意向提出人不在登记旅客内，需要先核实身份才能办理${name}。` };
    }
    if (item.reason === 'scope_not_authorized') {
        return { code:'scope_not_authorized',question:`现有委托未覆盖这段行程或${name}事项，需要补充授权后才能代办。` };
    }
    if (item.reason === 'delegation_missing' || item.reason === 'chain_broken') {
        return { code:'delegation_missing',question:`这条代转达缺少覆盖整条转达关系的有效委托，需要核实授权后才能办理${name}。` };
    }
    const inferred = new Set(candidates.map(value => value.reason));
    if (inferred.has('nested_negation') || inferred.has('mixed_cues')) {
        return { code:'unclear_attitude',question:`请用一句话确认对${name}的实际要求。` };
    }
    if (inferred.has('question')) {
        return { code:'question_or_request',question:`您是在询问${name}的情况，还是有明确的安排要求？` };
    }
    return { code:'missing_attitude',question:`对${name}是希望安排、希望避开，还是都可以？` };
}

function evidenceFor(candidates: Candidate[]) {
    const citations = new Map<string,Evidence>();
    for (const candidate of candidates) {
        for (const {evidence} of candidate.findings) {
            citations.set(evidence.start + ':' + evidence.end,evidence);
        }
    }
    return [...citations.values()].sort((a,b) => a.start - b.start || a.end - b.end);
}

function locate(decision: Decision, context: Context) {
    const traveler = context.travelers.find(item => item.id === decision.traveler);
    const leg = context.legs.find(item => item.id === decision.leg);
    const labels = [traveler?.aliases[0],leg?.aliases[0]].filter(Boolean);
    return labels.length ? '关于' + labels.join('在') + '：' : '';
}

export function triage(analysis: Analysis, context: Context,
    resolved: Iterable<string> = [], resolvedVerifications: Iterable<string> = []): Disposition {
    const recognized = new Set(resolved);
    const settledVerifications = new Set(resolvedVerifications);
    const structural = analysis.notices.filter(notice => editCodes.has(notice.code));
    const grouped = new Map<string,Question>();
    const actionable = analysis.decisions.filter(item => item.status === 'usable').length;
    const contextual = analysis.candidates.filter(item => item.source === 'context').length;
    const verifications = analysis.verifications.filter(item => !settledVerifications.has(item.id));
    for (const item of analysis.decisions) {
        if (item.status !== 'review' || recognized.has(item.key)) {
            continue;
        }
        const options = [...item.alternatives,...item.fallback];
        const message = language(item,options);
        const group = [message.code,item.traveler,item.leg,message.code === 'seat_side' ? 'side' : item.topic].join('/');
        const pair = grouped.get(group);
        const evidence = evidenceFor(options);
        if (pair) {
            pair.decisions.push(item.key);
            const combined = new Map([...pair.evidence,...evidence].map(value => [value.start + ':' + value.end,value]));
            pair.evidence = [...combined.values()].sort((a,b) => a.start - b.start || a.end - b.end);
        } else {
            grouped.set(group,{
                code:message.code,
                topic:item.topic,
                traveler:item.traveler,
                leg:item.leg,
                decisions:[item.key],
                question:locate(item,context) + message.question,
                evidence,
            });
        }
    }
    const questions = [...grouped.values()].sort((a,b) => compareStrings(a.decisions[0],b.decisions[0]));
    const completed = analysis.decisions.some(item => recognized.has(item.key));
    const needsClarification = questions.length || verifications.length;
    return {
        phase:structural.length ? 'edit' : needsClarification ? 'clarify' : actionable || completed ? 'ready' : 'empty',
        questions,
        structural,
        verifications,
        actionable,
        contextual,
    };
}

export function summarizeTriage(rows: { id: string; disposition: Disposition }[]) {
    const totals: Record<Disposition['phase'],number> = { ready:0,clarify:0,edit:0,empty:0 };
    const unresolved = new Map<string,string[]>();
    for (const {id,disposition} of rows) {
        totals[disposition.phase] += 1;
        const codes = sortedUnique([
            ...disposition.questions.map(item => item.code),
            ...disposition.structural.map(item => item.code),
        ]);
        for (const code of codes) {
            const cases = unresolved.get(code) ?? [];
            cases.push(id);
            unresolved.set(code,cases);
        }
    }
    return {
        totals,
        reasons:[...unresolved].sort(([a],[b]) => compareStrings(a,b))
            .map(([code,ids]) => ({code,cases:ids.length,ids})),
    };
}
