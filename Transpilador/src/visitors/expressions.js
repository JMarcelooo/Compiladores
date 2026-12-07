const { rustString } = require('../utils/formatters');
const { storedValue, classExpr } = require('./declarations');
const { hasSideEffects } = require('../core/analysis');

/** Objetos e funções globais do JS disponíveis no runtime. */
const GLOBALS = new Set([
    'console', 'Math', 'JSON', 'Object', 'Array', 'Number', 'String', 'Boolean',
    'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'Error', 'TypeError', 'RangeError',
    'SyntaxError', 'ReferenceError', 'EvalError', 'Promise', 'Map', 'Set', 'setTimeout',
    'setInterval', 'clearTimeout', 'clearInterval', 'queueMicrotask', 'prompt', 'globalThis',
]);

const BINARY_OPS = {
    '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '%': 'rem', '**': 'pow',
    '==': 'eq', '!=': 'neq', '===': 'strict_eq', '!==': 'strict_neq',
    '<': 'lt', '>': 'gt', '<=': 'lte', '>=': 'gte',
    '&': 'bit_and', '|': 'bit_or', '^': 'bit_xor', '<<': 'shl', '>>': 'shr', '>>>': 'ushr',
    'instanceof': 'instance_of', 'in': 'in_op',
};

const isOptional = (n) => n && (n.type === 'OptionalMemberExpression' || n.type === 'OptionalCallExpression');

/** Nome estático de uma propriedade (obj.nome, obj["nome"], obj[0]). */
function staticKey(node) {
    if (!node.computed) return node.property.type === 'Identifier' ? node.property.name : null;
    if (node.property.type === 'StringLiteral') return node.property.value;
    if (node.property.type === 'NumericLiteral') return String(node.property.value);
    return null;
}

/** Objeto de um acesso dentro de uma cadeia opcional (a?.b). */
function chainObject(objNode, optional, t, opts) {
    let code = isOptional(objNode) ? t.visitExpr(objNode, { chainLabel: opts.chainLabel }) : t.visitExpr(objNode);
    if (optional) {
        const tmp = t.uid('__opt');
        code = `{ let ${tmp} = ${code}; if rt::is_nullish(&${tmp}) { break ${opts.chainLabel} rt::new_undefined(); } ${tmp} }`;
    }
    return code;
}

/** Inicia uma cadeia opcional: `{ 'oc1: { ... } }` */
function withChain(node, t, opts, gen) {
    if (opts.chainLabel) return gen(opts);
    const label = `'${t.uid('oc')}`;
    return `{ ${label}: { ${gen({ ...opts, chainLabel: label })} } }`;
}

/**
 * Vetor de argumentos de uma chamada. Uma variável seguida de um argumento
 * com efeito colateral é copiada na hora: em `f(i, i++)` o 1º argumento
 * deve valer o `i` de antes do incremento.
 */
function argsVec(args, t) {
    if (!args.some(a => a.type === 'SpreadElement')) {
        return `vec![${args.map((a, i) => t.valueSnap(a, args.slice(i + 1))).join(', ')}]`;
    }
    const tmp = t.uid('__args');
    const parts = args.map((a, i) => a.type === 'SpreadElement'
        ? `rt::spread_into(&mut ${tmp}, ${t.ref(a.argument)});`
        : `${tmp}.push(${t.valueSnap(a, args.slice(i + 1))});`);
    return `{ let mut ${tmp}: Vec<JsVar> = Vec::new(); ${parts.join(' ')} ${tmp} }`;
}

function isGlobalRef(node, t, name) {
    return node.type === 'Identifier' && node.name === name && !t.lookup(name);
}

function superVar(t, node) {
    const info = t.lookup('%super');
    if (!info) throw t.error("'super' fora de uma classe com extends", node);
    return info.rust;
}

/** Nome da propriedade em `super.nome` (literal Rust); super[expr] não é suportado. */
function superKey(node, t) {
    const key = staticKey(node);
    if (key === null) throw t.error('Construção não suportada: super[expr]', node);
    return rustString(key);
}

function thisVar(t, node) {
    const info = t.lookup('%this');
    if (!info) throw t.error("'this' não disponível aqui", node);
    return info.rust;
}

function memberExpr(node, t, opts) {
    if (node.object.type === 'Super') {
        const key = staticKey(node);
        if (key === null) throw t.error('Construção não suportada: super[expr]', node);
        return `rt::super_get(&${superVar(t, node)}, ${rustString(key)})`;
    }
    if (node.property.type === 'PrivateName') t.visit(node.property);
    const gen = (o) => {
        const obj = (o.chainLabel ? chainObject(node.object, node.optional, t, o) : null);
        const objRef = obj ? `&${obj}` : t.refSnap(node.object, [node.property]);
        const key = staticKey(node);
        if (key !== null) return `rt::get(${objRef}, ${rustString(key)})`;
        return `rt::get_key(${objRef}, ${t.ref(node.property)})`;
    };
    if (node.type === 'OptionalMemberExpression') return withChain(node, t, opts, gen);
    return gen(opts);
}

function callExpr(node, t, opts) {
    const callee = node.callee;
    const hasSpread = node.arguments.some(a => a.type === 'SpreadElement');

    if (callee.type === 'Super') {
        const sv = superVar(t, node);
        const cls = (t.context.classes || [])[t.context.classes.length - 1];
        const inits = cls && cls.hasFields ? cls.fieldInits(t).join(' ') + ' ' : '';
        return `{ rt::super_call(&${sv}, &${thisVar(t, node)}, ${argsVec(node.arguments, t)}); ${inits}rt::new_undefined() }`;
    }
    if ((callee.type === 'MemberExpression') && callee.object.type === 'Super') {
        const key = staticKey(callee);
        return `rt::super_method(&${superVar(t, node)}, &${thisVar(t, node)}, ${rustString(key)}, ${argsVec(node.arguments, t)})`;
    }
    if (callee.type === 'MemberExpression' && !hasSpread && isGlobalRef(callee.object, t, 'console')) {
        const m = staticKey(callee);
        const refs = t.refList(node.arguments).join(', ');
        if (m === 'log' || m === 'info' || m === 'debug') return `rt::log(&[${refs}])`;
        if (m === 'error' || m === 'warn') return `rt::log_error(&[${refs}])`;
    }
    if (!hasSpread && isGlobalRef(callee, t, 'prompt')) {
        return `rt::prompt(&[${t.refList(node.arguments).join(', ')}])`;
    }

    const gen = (o) => {
        let call;
        const isMember = callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression';
        if (isMember) {
            if (callee.property.type === 'PrivateName') t.visit(callee.property);
            const later = callee.computed ? [callee.property, ...node.arguments] : node.arguments;
            const objCode = o.chainLabel ? `&${chainObject(callee.object, callee.optional, t, o)}` : t.refSnap(callee.object, later);
            const key = staticKey(callee);
            if (node.optional) {
                // obj.metodo?.()
                const fnTmp = t.uid('__f');
                const objTmp = t.uid('__o');
                const getter = key !== null ? `rt::get(&${objTmp}, ${rustString(key)})` : `rt::get_key(&${objTmp}, ${t.ref(callee.property)})`;
                return `{ let ${objTmp} = (${objCode}).clone(); let ${fnTmp} = ${getter}; if rt::is_nullish(&${fnTmp}) { break ${o.chainLabel} rt::new_undefined(); } rt::call_this(&${fnTmp}, ${objTmp}, ${argsVec(node.arguments, t)}) }`;
            }
            if (key !== null) call = `rt::call_method(${objCode}, ${rustString(key)}, ${argsVec(node.arguments, t)})`;
            else call = `rt::call_method_key(${objCode}, ${t.ref(callee.property)}, ${argsVec(node.arguments, t)})`;
            return call;
        }
        let fnCode = o.chainLabel ? chainObject(callee, node.optional, t, o) : null;
        const fnRef = fnCode ? `&${fnCode}` : t.refSnap(callee, node.arguments);
        return `rt::call(${fnRef}, ${argsVec(node.arguments, t)})`;
    };
    if (node.type === 'OptionalCallExpression') return withChain(node, t, opts, gen);
    return gen(opts);
}

function arithmeticAssign(op) {
    return BINARY_OPS[op.slice(0, -1)];
}

module.exports = {
    GLOBALS,

    Identifier(node, t) {
        const info = t.lookup(node.name);
        if (info) return `${info.rust}.clone()`;
        if (node.name === 'undefined') return 'rt::new_undefined()';
        if (node.name === 'NaN') return 'rt::new_num(f64::NAN)';
        if (node.name === 'Infinity') return 'rt::new_num(f64::INFINITY)';
        if (GLOBALS.has(node.name)) return `rt::global(${rustString(node.name)})`;
        if (node.name === 'arguments') throw t.error("'arguments' não está disponível em arrow functions no nível superior", node);
        throw t.undeclaredError(node.name, node);
    },

    ThisExpression(node, t) {
        return `${thisVar(t, node)}.clone()`;
    },

    ArrayExpression(node, t) {
        const later = (i) => node.elements.slice(i + 1).filter(Boolean);
        if (!node.elements.some(e => e && e.type === 'SpreadElement')) {
            const items = node.elements.map((el, i) => el ? t.valueSnap(el, later(i)) : 'rt::new_undefined()');
            return `rt::new_array(vec![${items.join(', ')}])`;
        }
        const tmp = t.uid('__itens');
        const parts = node.elements.map((el, i) => {
            if (!el) return `${tmp}.push(rt::new_undefined());`;
            if (el.type === 'SpreadElement') return `rt::spread_into(&mut ${tmp}, ${t.ref(el.argument)});`;
            return `${tmp}.push(${t.valueSnap(el, later(i))});`;
        });
        return `{ let mut ${tmp}: Vec<JsVar> = Vec::new(); ${parts.join(' ')} rt::new_array(${tmp}) }`;
    },

    ObjectExpression(node, t) {
        const staticEntries = [];
        const dynamic = [];
        const tmp = t.uid('__objeto');
        node.properties.forEach((prop, idx) => {
            if (prop.type === 'SpreadElement') {
                dynamic.push(`rt::object_spread(&${tmp}, ${t.ref(prop.argument)});`);
                return;
            }
            let keyName = null;
            let keyCode;
            if (prop.computed) {
                keyCode = t.visitExpr(prop.key);
            } else {
                keyName = prop.key.type === 'Identifier' ? prop.key.name : String(prop.key.value);
            }
            let value;
            if (prop.type === 'ObjectMethod') {
                if (prop.kind !== 'method') throw t.error('Construção não suportada: getters e setters (get/set)', prop);
                value = t.functionExpr(prop, keyName || '', { method: true });
            } else {
                const v = prop.value;
                const opts = (v.type === 'FunctionExpression' || v.type === 'ArrowFunctionExpression' || v.type === 'ClassExpression') ? { name: keyName || '' } : {};
                value = t.valueSnap(v, node.properties.slice(idx + 1), opts);
            }
            if (keyName !== null && dynamic.length === 0) {
                staticEntries.push(`(${rustString(keyName)}, ${value})`);
            } else if (keyName !== null) {
                dynamic.push(`rt::set(&${tmp}, ${rustString(keyName)}, &${value});`);
            } else {
                dynamic.push(`rt::set_key(&${tmp}, &${keyCode}, &${value});`);
            }
        });
        const base = `rt::new_object(vec![${staticEntries.join(', ')}])`;
        if (dynamic.length === 0) return base;
        return `{ let ${tmp} = ${base}; ${dynamic.join(' ')} ${tmp} }`;
    },

    FunctionExpression(node, t, opts) {
        return t.functionExpr(node, (node.id && node.id.name) || opts.name || '');
    },

    ArrowFunctionExpression(node, t, opts) {
        return t.functionExpr(node, opts.name || '');
    },

    ClassExpression(node, t, opts) {
        return classExpr(node, t, opts.name);
    },

    BinaryExpression(node, t) {
        const fn = BINARY_OPS[node.operator];
        if (!fn) throw t.error(`Operador não suportado: ${node.operator}`, node);
        if (node.left.type === 'PrivateName') t.visit(node.left);
        return `rt::${fn}(${t.refList([node.left, node.right]).join(', ')})`;
    },

    /** `a || b` e `a && b` retornam um dos operandos (curto-circuito). */
    LogicalExpression(node, t) {
        const left = t.visitExpr(node.left);
        const right = t.visitExpr(node.right);
        let test;
        if (node.operator === '||') test = 'rt::is_truthy(&__l)';
        else if (node.operator === '&&') test = '!rt::is_truthy(&__l)';
        else test = '!rt::is_nullish(&__l)';
        return `{ let __l = ${left}; if ${test} { __l } else { ${right} } }`;
    },

    ConditionalExpression(node, t) {
        return `(if ${t.cond(node.test)} { ${t.visitExpr(node.consequent)} } else { ${t.visitExpr(node.alternate)} })`;
    },

    UnaryExpression(node, t) {
        const op = node.operator;
        if (op === 'typeof' && node.argument.type === 'Identifier' && !t.lookup(node.argument.name)
            && !GLOBALS.has(node.argument.name) && !['undefined', 'NaN', 'Infinity'].includes(node.argument.name)) {
            return 'rt::new_str("undefined")';
        }
        if (op === 'delete') {
            const m = node.argument;
            if (m.type !== 'MemberExpression') return 'rt::new_bool(true)';
            const key = staticKey(m);
            const keyCode = key !== null ? `&rt::new_str(${rustString(key)})` : t.ref(m.property);
            return `rt::delete_key(${t.ref(m.object)}, ${keyCode})`;
        }
        const arg = t.ref(node.argument);
        switch (op) {
            case '!': return `rt::not(${arg})`;
            case '-': return `rt::neg(${arg})`;
            case '+': return `rt::plus(${arg})`;
            case '~': return `rt::bit_not(${arg})`;
            case 'typeof': return `rt::typeof_js(${arg})`;
            case 'void': return `{ let _ = ${t.visitExpr(node.argument)}; rt::new_undefined() }`;
            default: throw t.error(`Operador não suportado: ${op}`, node);
        }
    },

    UpdateExpression(node, t) {
        const delta = node.operator === '++' ? '1.0' : '-1.0';
        const arg = node.argument;
        if (arg.type === 'Identifier') {
            const info = t.lookup(arg.name);
            if (!info) throw t.undeclaredError(arg.name, arg);
            if (info.kind === 'const') throw t.error(`Atribuição a uma constante: '${arg.name}'`, arg);
            return `rt::update_var(&${info.rust}, ${delta}, ${node.prefix})`;
        }
        if (arg.type === 'MemberExpression' && arg.object.type === 'Super') {
            // `super.x++`: lê o valor no protótipo pai e grava em `this`
            const key = superKey(arg, t);
            const old = t.uid('__antigo');
            const novo = t.uid('__novo');
            return `{ let ${old} = rt::plus(&rt::super_get(&${superVar(t, arg)}, ${key})); let ${novo} = rt::add(&${old}, &rt::new_num(${delta})); `
                + `rt::set(&${thisVar(t, arg)}, ${key}, &${novo}); ${node.prefix ? novo : old} }`;
        }
        if (arg.type === 'MemberExpression') {
            const key = staticKey(arg);
            const keyCode = key !== null ? `&rt::new_str(${rustString(key)})` : t.ref(arg.property);
            return `rt::update_prop(${t.ref(arg.object)}, ${keyCode}, ${delta}, ${node.prefix})`;
        }
        throw t.error('Alvo inválido para ++/--', node);
    },

    AssignmentExpression(node, t) {
        const op = node.operator;
        const left = node.left;
        const hint = left.type === 'Identifier' ? left.name : '';
        const rightNode = node.right;
        const right = () => t.visitExpr(rightNode, ['FunctionExpression', 'ArrowFunctionExpression', 'ClassExpression'].includes(rightNode.type) ? { name: hint } : {});
        const logical = { '||=': 'rt::is_truthy(&__l)', '&&=': '!rt::is_truthy(&__l)', '??=': '!rt::is_nullish(&__l)' }[op];

        if (left.type === 'Identifier') {
            const info = t.lookup(left.name);
            if (!info) throw t.undeclaredError(left.name, left, true);
            if (info.kind === 'const') throw t.error(`Atribuição a uma constante: '${left.name}'`, left);
            const v = info.rust;
            if (op === '=') return `rt::assign(&${v}, &${right()})`;
            if (logical) return `{ let __l = ${v}.clone(); if ${logical} { rt::copy(&__l) } else { rt::assign(&${v}, &${right()}) } }`;
            const fn = arithmeticAssign(op);
            if (!fn) throw t.error(`Operador não suportado: ${op}`, node);
            // `x += f()`: o valor atual de x é lido antes de avaliar f()
            const current = hasSideEffects(rightNode) ? `&rt::copy(&${v})` : `&${v}`;
            return `rt::assign(&${v}, &rt::${fn}(${current}, ${t.ref(rightNode)}))`;
        }
        if (left.type === 'MemberExpression' && left.object.type === 'Super') {
            // `super.x = v` grava a propriedade em `this`; nas formas compostas
            // (`super.x += v`) o valor atual é lido no protótipo pai.
            const key = superKey(left, t);
            const self = `&${thisVar(t, left)}`;
            if (op === '=') return `rt::set(${self}, ${key}, &${right()})`;
            const current = `rt::super_get(&${superVar(t, left)}, ${key})`;
            if (logical) {
                return `{ let __l = ${current}; if ${logical} { __l } else { rt::set(${self}, ${key}, &${right()}) } }`;
            }
            const fn = arithmeticAssign(op);
            if (!fn) throw t.error(`Operador não suportado: ${op}`, node);
            return `rt::set(${self}, ${key}, &rt::${fn}(&${current}, ${t.ref(rightNode)}))`;
        }
        if (left.type === 'MemberExpression') {
            if (left.property.type === 'PrivateName') t.visit(left.property);
            const key = staticKey(left);
            if (op === '=') {
                if (key !== null) return `rt::set(${t.refSnap(left.object, [rightNode])}, ${rustString(key)}, &${right()})`;
                const objRef = t.refSnap(left.object, [left.property, rightNode]);
                return `rt::set_key(${objRef}, ${t.refSnap(left.property, [rightNode])}, &${right()})`;
            }
            const o = t.uid('__o');
            const k = t.uid('__k');
            const keyCode = key !== null ? `rt::new_str(${rustString(key)})` : t.visitExpr(left.property);
            if (logical) {
                return `{ let ${o} = rt::copy(&${t.visitExpr(left.object)}); let ${k} = ${keyCode}; let __l = rt::get_key(&${o}, &${k}); if ${logical} { __l } else { rt::set_key(&${o}, &${k}, &${right()}) } }`;
            }
            const fn = arithmeticAssign(op);
            if (!fn) throw t.error(`Operador não suportado: ${op}`, node);
            return `{ let ${o} = rt::copy(&${t.visitExpr(left.object)}); let ${k} = ${keyCode}; rt::set_key(&${o}, &${k}, &rt::${fn}(&rt::get_key(&${o}, &${k}), ${t.ref(rightNode)})) }`;
        }
        if (left.type === 'ArrayPattern' || left.type === 'ObjectPattern') {
            if (op !== '=') throw t.error('Desestruturação só pode ser usada com =', node);
            const tmp = t.uid('__valor');
            return `{ let ${tmp} = ${right()};\n${t.bindPattern(left, `${tmp}.clone()`, 'assign')}\n${tmp} }`;
        }
        throw t.error('Alvo de atribuição inválido', node);
    },

    SequenceExpression(node, t) {
        const parts = node.expressions.map(e => t.visitExpr(e));
        const last = parts.pop();
        return `{ ${parts.map(p => `${p};`).join(' ')} ${last} }`;
    },

    MemberExpression(node, t, opts) { return memberExpr(node, t, opts); },
    OptionalMemberExpression(node, t, opts) { return memberExpr(node, t, opts); },
    CallExpression(node, t, opts) { return callExpr(node, t, opts); },
    OptionalCallExpression(node, t, opts) { return callExpr(node, t, opts); },

    NewExpression(node, t) {
        return `rt::construct(${t.ref(node.callee)}, ${argsVec(node.arguments, t)})`;
    },

    AwaitExpression(node, t) {
        return `rt::await_value(${t.ref(node.argument)})`;
    },

    YieldExpression(node, t) {
        if (!t.fn.isGenerator) throw t.error("'yield' fora de uma função generator", node);
        if (node.delegate) return `rt::yield_all(${t.ref(node.argument)})`;
        return `rt::yield_value(${node.argument ? t.ref(node.argument) : '&rt::new_undefined()'})`;
    },

    ParenthesizedExpression(node, t) {
        return t.visitExpr(node.expression);
    },
};
