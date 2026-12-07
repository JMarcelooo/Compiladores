// Análises estáticas sobre a AST (formato ESTree, gerada pelo Parser) usadas pela geração de código:
//  * nomes livres usados por uma função (para saber o que a closure Rust captura);
//  * declarações de cada escopo (para "hoisting" de funções e variáveis).

const SKIP_KEYS = new Set(['type', 'loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments', 'range']);

const FUNCTION_TYPES = new Set([
    'FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression',
    'ObjectMethod', 'ClassMethod', 'ClassPrivateMethod',
]);

function isNode(x) {
    return x && typeof x === 'object' && typeof x.type === 'string';
}

/** Percorre todos os filhos de um nó. */
function forEachChild(node, fn) {
    for (const key of Object.keys(node)) {
        if (SKIP_KEYS.has(key)) continue;
        const val = node[key];
        if (Array.isArray(val)) {
            val.forEach(v => { if (isNode(v)) fn(v, node, key); });
        } else if (isNode(val)) {
            fn(val, node, key);
        }
    }
}

const freeNamesCache = new WeakMap();

/**
 * Conjunto (super-aproximado) de nomes referenciados dentro de `node`.
 * Inclui os marcadores especiais '%this' e '%super'.
 */
function referencedNames(node) {
    if (freeNamesCache.has(node)) return freeNamesCache.get(node);
    const names = new Set();
    (function walk(n, parent, key) {
        if (n.type === 'Identifier') {
            const isProp = parent && (
                ((parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') && key === 'property' && !parent.computed) ||
                ((parent.type === 'ObjectProperty' || parent.type === 'ObjectMethod' || parent.type === 'ClassMethod' || parent.type === 'ClassProperty') && key === 'key' && !parent.computed && !(parent.shorthand))
            );
            if (!isProp) names.add(n.name);
            return;
        }
        if (n.type === 'ThisExpression') names.add('%this');
        if (n.type === 'Super') { names.add('%super'); names.add('%this'); }
        forEachChild(n, walk);
    })(node, null, null);
    freeNamesCache.set(node, names);
    return names;
}

/** Nomes declarados por um padrão (identificador ou desestruturação). */
function patternNames(pattern, out = []) {
    if (!pattern) return out;
    switch (pattern.type) {
        case 'Identifier': out.push(pattern.name); break;
        case 'ObjectPattern':
            pattern.properties.forEach(p => patternNames(p.type === 'RestElement' ? p.argument : p.value, out));
            break;
        case 'ArrayPattern': pattern.elements.forEach(e => patternNames(e, out)); break;
        case 'AssignmentPattern': patternNames(pattern.left, out); break;
        case 'RestElement': patternNames(pattern.argument, out); break;
        default: break;
    }
    return out;
}

/**
 * Coleta os nomes declarados com `var` dentro do corpo de uma função
 * (sem entrar em funções internas).
 */
function collectVarNames(stmts) {
    const names = [];
    (function walk(n) {
        if (FUNCTION_TYPES.has(n.type) || n.type === 'ClassDeclaration' || n.type === 'ClassExpression') return;
        if (n.type === 'VariableDeclaration' && n.kind === 'var') {
            n.declarations.forEach(d => patternNames(d.id, names));
        }
        forEachChild(n, walk);
    })({ type: 'Block', body: stmts });
    return [...new Set(names)];
}

/**
 * Lista as funções (e classes) existentes em uma lista de comandos, com a
 * posição a partir da qual elas podem ser executadas. Declarações de função
 * são "içadas" para o início do bloco em que estão.
 */
function collectFunctions(stmts) {
    const fns = [];
    (function walk(n, blockStart) {
        if (FUNCTION_TYPES.has(n.type) || n.type === 'ClassDeclaration' || n.type === 'ClassExpression' || n.type === 'ClassProperty') {
            const start = n.type === 'FunctionDeclaration' ? blockStart : n.start;
            fns.push({ node: n, start });
        }
        const newBlockStart = (n.type === 'BlockStatement' || n.type === 'Block') ? n.start ?? blockStart : blockStart;
        forEachChild(n, child => walk(child, newBlockStart));
    })({ type: 'Block', body: stmts, start: -1 }, -1);
    return fns;
}

/**
 * Decide quais declarações let/const/class de um escopo precisam ser
 * pré-declaradas no início do bloco: as que são usadas por alguma função
 * criada antes do fim da própria declaração (recursão, closures, funções
 * declaradas que usam variáveis globais declaradas depois etc.).
 */
function computeHoisted(stmts) {
    const fns = collectFunctions(stmts);
    const hoisted = new Set();
    for (const stmt of stmts) {
        let decls = [];
        if (stmt.type === 'VariableDeclaration' && stmt.kind !== 'var') {
            decls = stmt.declarations.map(d => ({ names: patternNames(d.id), end: d.end }));
        } else if (stmt.type === 'ClassDeclaration') {
            decls = [{ names: [stmt.id.name], end: stmt.end }];
        }
        for (const d of decls) {
            for (const name of d.names) {
                if (fns.some(f => f.start < d.end && referencedNames(f.node).has(name))) {
                    hoisted.add(name);
                }
            }
        }
    }
    return hoisted;
}

/** O comando sempre desvia o fluxo (return/throw/break/continue)? */
function alwaysExits(stmt) {
    if (!stmt) return false;
    switch (stmt.type) {
        case 'ReturnStatement': case 'ThrowStatement': case 'BreakStatement': case 'ContinueStatement': return true;
        case 'BlockStatement': return stmt.body.length > 0 && alwaysExits(stmt.body[stmt.body.length - 1]);
        case 'IfStatement': return !!stmt.alternate && alwaysExits(stmt.consequent) && alwaysExits(stmt.alternate);
        default: return false;
    }
}

const SIDE_EFFECT_TYPES = new Set([
    'CallExpression', 'OptionalCallExpression', 'NewExpression', 'AssignmentExpression',
    'UpdateExpression', 'YieldExpression', 'AwaitExpression', 'ClassExpression',
]);

/**
 * A expressão pode alterar variáveis ao ser avaliada (chamada, atribuição,
 * ++/--, await, yield)? Corpos de funções não são executados ao serem
 * criados, então não são examinados.
 */
function hasSideEffects(node) {
    if (!isNode(node)) return false;
    if (SIDE_EFFECT_TYPES.has(node.type)) return true;
    if (FUNCTION_TYPES.has(node.type)) return false;
    let found = false;
    forEachChild(node, child => { if (!found && hasSideEffects(child)) found = true; });
    return found;
}

/** Funções (e classes) que aparecem dentro de um nó. */
function functionsIn(node) {
    return collectFunctions([node]).map(f => f.node);
}

module.exports = {
    functionsIn,
    forEachChild,
    referencedNames,
    patternNames,
    collectVarNames,
    computeHoisted,
    alwaysExits,
    hasSideEffects,
    FUNCTION_TYPES,
};
