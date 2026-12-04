import { invalid, topics, type Context, type Evidence } from '../types.js';
import { connectorKinds, validatePolicy, type Policy } from '../language/policy.js';
import type { Expected, Sample } from '../semantics/sample-metrics.js';
import type { Actor } from './state.js';
import type { IncomingHttpHeaders } from 'node:http';

export type Input = Record<string,unknown>;
const reserved = new Set(Object.getOwnPropertyNames(Object.prototype));
const polarities = ['favor','avoid','neutral'] as const;

export function record(value: unknown): Input {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        invalid('input','请求须是 JSON 对象');
    }
    return value as Input;
}

export function id(value: unknown,label: string): string {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/u.test(value) || reserved.has(value)) {
        invalid('id',label + '须是最多 64 位的字母、数字、下划线或连字符');
    }
    return value;
}

export function text(value: unknown,label: string,maximum: number, preserve = false): string {
    if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
        invalid('text',label + '不可为空且最长为 ' + maximum + ' 个字符');
    }
    return preserve ? value : value.trim();
}

export function int(value: unknown,label: string,smallest: number,largest: number): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < smallest || value > largest) {
        invalid('integer',label + '超出允许的整数范围');
    }
    return value;
}

export function select<T extends string>(value: unknown,label: string,options: readonly T[]): T {
    if (typeof value !== 'string' || !options.includes(value as T)) {
        invalid('option',label + '不在支持的值中');
    }
    return value as T;
}

export function optional<T>(value: unknown,parse: (input: unknown) => T) {
    return value === undefined ? undefined : parse(value);
}

export function list<T>(value: unknown,name: string,cap: number,parse: (value: unknown) => T, min = 0): T[] {
    if (!Array.isArray(value) || value.length < min || value.length > cap) {
        invalid('array',name + '应由 ' + min + ' 到 ' + cap + ' 项组成');
    }
    return value.map(parse);
}

function entity(value: unknown) {
    const data = record(value);
    return {
        id:id(data.id,'办理对象编号'),
        aliases:list(data.aliases,'原文别名',8,word => text(word,'别名',24),1),
    };
}

export function context(value: unknown): Context {
    if (value === undefined) {
        return { travelers: [],legs: [] };
    }
    const data = record(value);
    const parsed: Context = {
        travelers:list(data.travelers ?? [],'旅客范围',6,entity),
        legs:list(data.legs ?? [],'行程范围',6,entity),
    };
    if (data.speaker !== undefined) {
        parsed.speaker = id(data.speaker,'外层发话人编号');
        if (!parsed.travelers.some(person => person.id === parsed.speaker)) {
            invalid('speaker_unknown','外层发话人必须是已登记旅客之一');
        }
    }
    return parsed;
}

export function evidence(value: unknown): Evidence {
    const data = record(value);
    return {
        start:int(data.start,'出处起点',0,3000),
        end:int(data.end,'出处终点',1,3000),
        text:text(data.text,'原文',3000,true),
    };
}

export function policy(data: Input): Policy {
    const parseTopic = (value: unknown) => {
        const item = record(value);
        return { word:text(item.word,'席位用语',32),topic:select(item.topic,'意向类别',topics),
            implied:optional(item.implied,v => select(v,'默认态度',polarities)) };
    };
    const parseCue = (value: unknown) => {
        const item = record(value);
        return { word:text(item.word,'偏好用语',32),polarity:select(item.polarity,'态度',polarities),
            strength:select(item.strength,'力度',['request','strong','flexible']),
            direction:select(item.direction,'修饰方向',['before','after','either']) };
    };
    const parseConnector = (value: unknown) => {
        const item = record(value);
        return { word:text(item.word,'衔接用语',32),kind:select(item.kind,'衔接方式',connectorKinds) };
    };
    return validatePolicy({
        version:id(data.version,'词表版本'),
        topics:list(data.topics,'席位用语',128,parseTopic,4),
        cues:list(data.cues,'偏好用语',128,parseCue,3),
        connectors:list(data.connectors,'衔接词',96,parseConnector),
        distance:int(data.distance,'修饰距离',4,30),
    });
}

function label(value: unknown): Expected {
    const data = record(value);
    const scope = (v: unknown) => v === '*' ? '*' : id(v,'范围');
    return {
        topic:select(data.topic,'意向类别',topics),
        traveler:scope(data.traveler),
        leg:scope(data.leg),
        polarity:select(data.polarity,'态度',[...polarities,'unknown']),
        evidenceText:optional(data.evidenceText,v => text(v,'原文标注',3000,true)),
    };
}

export function sample(value: unknown): Sample {
    const data = record(value);
    return {
        id:id(data.id,'样本编号'),
        text:text(data.text,'留言原文',3000,true),
        context:context(data.context),
        expected:list(data.expected,'人工标注',216,label),
    };
}

export function actor(headers: IncomingHttpHeaders): Actor {
    return {
        id:id(headers['x-desk-user'],'员工编号'),
        role:select(headers['x-desk-role'],'角色',['agent','editor','auditor']),
    };
}

export function revision(value: unknown): number {
    return int(value,'工单版本',1,Number.MAX_SAFE_INTEGER);
}

export function decision(value: unknown) {
    const key = text(value,'偏好编号',150);
    if (!/^(quiet|window|aisle|adjacent|accessible|forward)\/(?:[A-Za-z0-9_-]{1,64}|\*)\/(?:[A-Za-z0-9_-]{1,64}|\*)$/u.test(key)) {
        invalid('decision_key','偏好编号不符合主题、旅客及行程格式');
    }
    return key;
}

export function polarity(value: unknown) {
    return select(value,'态度',polarities);
}

function scopedIds(value: unknown, label: string, known: string[]): string[] {
    const ids = list(value,label,8,(item) => item === '*' ? '*' : id(item,label));
    if (ids.includes('*') && ids.length > 1) {
        invalid('scope_wildcard',label + '选择“全部”时不能再列具体项目');
    }
    const concrete = ids.filter(item => item !== '*');
    if (concrete.some(item => !known.includes(item))) {
        invalid('scope_unknown',label + '引用了没有登记的对象');
    }
    return ids;
}

export function delegationInput(data: Input, context: Context) {
    const knownTravelers = context.travelers.map(person => person.id);
    const knownLegs = context.legs.map(leg => leg.id);
    const trustee = id(data.trustee,'受托方编号');
    const principal = id(data.principal,'委托方编号');
    if (!knownTravelers.includes(trustee) || !knownTravelers.includes(principal)) {
        invalid('delegation_party','受托方与委托方必须都是已登记旅客');
    }
    if (trustee === principal) {
        invalid('delegation_self','委托方与受托方不能是同一旅客');
    }
    const legIds = scopedIds(data.legs ?? ['*'],'授权行程',knownLegs);
    const topicList = data.topics === undefined ? ['*']
        : scopedIds(data.topics,'授权席位事项',topics);
    if (!topicList.includes('*') && topicList.some(topic => !topics.includes(topic as never))) {
        invalid('delegation_topic','授权席位事项不在支持的主题中');
    }
    const relayers = scopedIds(data.relayers ?? [],'转达中转人',knownTravelers)
        .filter(item => item !== trustee && item !== principal);
    return {
        id: id(data.id,'委托编号'),
        trustee,
        principal,
        legs: legIds,
        topics: topicList,
        relayers,
        note: optional(data.note, v => text(v,'备注',300)),
    };
}

export function query(params: URLSearchParams,key: string,fallback: number,min: number,max: number) {
    const value = params.get(key);
    if (value === null) {
        return fallback;
    }
    if (!/^\d+$/u.test(value)) {
        invalid('query_number','查询参数必须为十进制整数');
    }
    return int(Number(value),key,min,max);
}
