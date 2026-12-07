const { rustString } = require('../utils/formatters');

const FRESH_TYPES = new Set([
    'NumericLiteral', 'StringLiteral', 'BooleanLiteral', 'NullLiteral', 'TemplateLiteral',
    'BinaryExpression', 'UnaryExpression', 'UpdateExpression', 'ArrayExpression', 'ObjectExpression',
    'FunctionExpression', 'ArrowFunctionExpression', 'ClassExpression', 'NewExpression', 'AssignmentExpression',
]);

const NAMED_TYPES = new Set(['FunctionExpression', 'ArrowFunctionExpression', 'ClassExpression']);

/**
 * Valor a ser guardado em uma variável. Expressões que já produzem um valor
 * novo são usadas diretamente; as demais (variáveis, propriedades, chamadas)
 * são copiadas com rt::copy para que primitivos não fiquem compartilhados.
 */
function storedValue(node, t, nameHint) {
    if (!node) return 'rt::new_undefined()';
    const code = t.visitExpr(node, NAMED_TYPES.has(node.type) ? { name: nameHint } : {});
    if (FRESH_TYPES.has(node.type)) return code;
    return `rt::copy(&${code})`;
}

/** Gera o valor de uma classe (declaração ou expressão). */
function classExpr(node, t, name) {
    const className = (node.id && node.id.name) || name || '';
    const cls = t.uid('__classe');
    const lines = ['{'];
    t.pushScope('class');
    let superVar = null;
    if (node.superClass) {
        superVar = t.uid('__super');
        lines.push(`let ${superVar} = rt::copy(&${t.visitExpr(node.superClass)});`);
        t.declare('%super', 'const', { rustName: superVar });
    }
    if (node.id && node.id.name) {
        t.declare(node.id.name, 'const', { rustName: cls });
    }

    const members = node.body.body;
    const fields = members.filter(m => m.type === 'ClassProperty' && !m.static);
    const ctorNode = members.find(m => m.type === 'ClassMethod' && m.kind === 'constructor');

    // Inicialização dos campos de instância (`campo = valor;`)
    const fieldInits = (tt) => fields.map(f => {
        if (f.computed) throw tt.error('Construção não suportada: campos de classe com nome calculado', f);
        const key = f.key.type === 'Identifier' ? f.key.name : String(f.key.value);
        return `rt::set(&this_, ${rustString(key)}, &${storedValue(f.value, tt, key)});`;
    });

    let ctorCode = null;
    const classInfo = { superVar, fieldInits, hasFields: fields.length > 0 };
    t.context.classes = t.context.classes || [];
    t.context.classes.push(classInfo);
    if (ctorNode) {
        const opts = superVar ? {} : { bodyPrefix: fieldInits };
        const captures = t.captureList(ctorNode, false);
        const closure = t.closure(ctorNode, false, opts);
        ctorCode = t.wrapCaptures(captures, closure);
    } else if (fields.length > 0) {
        // construtor implícito que inicializa os campos
        const fake = { type: 'ClassMethod', kind: 'constructor', params: [], body: { type: 'BlockStatement', body: [] } };
        const captures = [...new Set(fields.flatMap(f => t.captureList(f, true)))].filter(c => c !== 'this_');
        if (superVar && !captures.includes(superVar)) captures.push(superVar);
        const prefix = (tt) => {
            const out = [];
            if (superVar) out.push(`rt::super_call(&${superVar}, &this_, args.clone());`);
            return out.concat(fieldInits(tt));
        };
        ctorCode = t.wrapCaptures(captures, t.closure(fake, false, { bodyPrefix: prefix }));
    }

    const parentArg = superVar ? `Some(&${superVar})` : 'None';
    // A célula da classe é criada antes do construtor: ele pode usar o
    // nome da própria classe (`constructor() { P.total++ }`) e a closure
    // precisa capturar uma variável que já exista.
    lines.push(`let ${cls} = rt::new_undefined();`);
    if (ctorCode) lines.push(`rt::assign(&${cls}, &rt::new_class(${rustString(className)}, ${parentArg}, Some(${ctorCode})));`);
    else lines.push(`rt::assign(&${cls}, &rt::new_class_default(${rustString(className)}, ${parentArg}));`);

    for (const m of members) {
        if (m === ctorNode) continue;
        if (m.type === 'ClassMethod') {
            if (m.kind === 'get' || m.kind === 'set') throw t.error('Construção não suportada: getters e setters (get/set)', m);
            let keyCode;
            let fname;
            if (m.computed) {
                keyCode = `&rt::to_str(&${t.visitExpr(m.key)})`;
                fname = '';
            } else {
                fname = m.key.type === 'Identifier' ? m.key.name : String(m.key.value);
                keyCode = rustString(fname);
            }
            const fn = t.functionExpr(m, fname, { method: true });
            lines.push(`rt::define_method(&${cls}, ${keyCode}, ${fn}, ${!!m.static});`);
        } else if (m.type === 'ClassProperty') {
            if (!m.static) continue;
            const key = m.key.type === 'Identifier' ? m.key.name : String(m.key.value);
            lines.push(`rt::set(&${cls}, ${rustString(key)}, &${storedValue(m.value, t, key)});`);
        } else {
            t.visit(m); // gera o erro de construção não suportada
        }
    }
    t.context.classes.pop();
    t.popScope();
    lines.push(cls);
    lines.push('}');
    return lines.join('\n');
}

module.exports = {
    storedValue,
    classExpr,

    VariableDeclaration(node, t) {
        const lines = [];
        for (const decl of node.declarations) {
            if (!decl.init) {
                if (decl.id.type !== 'Identifier') throw t.error('Desestruturação sem valor inicial', decl);
                const existing = t.context.currentScope().vars.get(decl.id.name);
                if (node.kind === 'var' && t.lookup(decl.id.name)) continue;
                if (existing && existing.hoisted) continue;
                lines.push(t.bindName(decl.id, 'rt::new_undefined()', node.kind));
                continue;
            }
            const hint = decl.id.type === 'Identifier' ? decl.id.name : '';
            const value = storedValue(decl.init, t, hint);
            lines.push(t.bindPattern(decl.id, value, node.kind));
        }
        return lines.join('\n');
    },

    /** Função declarada fora de uma lista de comandos (ex.: `if (x) function f() {}`). */
    FunctionDeclaration(node, t) {
        const rust = t.declare(node.id.name, 'function', { hoisted: true });
        return `let ${rust} = rt::new_undefined();\nrt::assign(&${rust}, &${t.functionExpr(node, node.id.name)});`;
    },

    ClassDeclaration(node, t) {
        return t.bindName(node.id, classExpr(node, t), 'class');
    },
};
