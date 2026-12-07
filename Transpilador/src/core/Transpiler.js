const visitorRegistry = require('../visitors/index');
const Context = require('./Context');
const { TranspileError } = require('./errors');
const { computeHoisted, collectVarNames, patternNames, alwaysExits, referencedNames, hasSideEffects } = require('./analysis');
const { storedValue } = require('../visitors/declarations');
const { reindent } = require('../utils/formatters');

/** Descrições amigáveis dos nós que o transpilador não suporta. */
const UNSUPPORTED = {
    RegExpLiteral: 'expressões regulares (/.../)',
    BigIntLiteral: 'números BigInt (123n)',
    TaggedTemplateExpression: 'template strings com tag (tag`...`)',
    WithStatement: 'o comando with',
    DebuggerStatement: 'o comando debugger',
    ImportDeclaration: 'import (módulos)',
    ExportNamedDeclaration: 'export (módulos)',
    ExportDefaultDeclaration: 'export (módulos)',
    ExportAllDeclaration: 'export (módulos)',
    ImportExpression: 'import() dinâmico',
    MetaProperty: 'new.target / import.meta',
    ClassPrivateProperty: 'campos privados de classe (#campo)',
    ClassPrivateMethod: 'métodos privados de classe (#metodo)',
    PrivateName: 'campos privados de classe (#campo)',
    StaticBlock: 'blocos static em classes',
    ClassAccessorProperty: 'accessor em classes',
};

/**
 * Transpilador JS -> Rust: percorre a AST (padrão Visitor) e gera o código.
 * Mantém a pilha de escopos (variáveis declaradas) e o contexto da função
 * atual (rótulos de laços, blocos try, generators/async).
 */
class RustTranspiler {
    constructor() {
        this.context = new Context();
        this.visitors = visitorRegistry;
        this.counter = 0;
    }

    uid(prefix) {
        this.counter++;
        return `${prefix}${this.counter}`;
    }

    error(message, node) {
        return new TranspileError(message, node);
    }

    /**
     * Erro para um nome que não foi encontrado em nenhum escopo. Se ele é
     * declarado mais adiante com let/const/class, o problema é o uso antes
     * da declaração (em JS: ReferenceError "Cannot access before initialization").
     */
    undeclaredError(name, node, assign = false) {
        if (this.scopes.some(s => s.lexicalNames && s.lexicalNames.has(name))) {
            return this.error(`'${name}' foi usada antes da sua declaração (variáveis let/const e classes só podem ser usadas depois de declaradas)`, node);
        }
        return this.error(assign ? `Atribuição a uma variável não declarada: '${name}'` : `Variável não declarada: '${name}'`, node);
    }

    // ------------------------------------------------------------------
    // Escopos
    // ------------------------------------------------------------------
    get scopes() { return this.context.scopes; }
    pushScope(kind) { return this.context.pushScope(kind); }
    popScope() { this.context.popScope(); }
    declare(name, kind, opts = {}) { return this.context.declare(name, kind, opts); }
    lookup(name) { return this.context.lookup(name); }
    get fn() { return this.context.fn; }

    // ------------------------------------------------------------------
    // Visitas
    // ------------------------------------------------------------------

    visit(node, opts) {
        if (!node) return 'rt::new_undefined()';
        const handler = this.visitors[node.type];
        if (handler) return handler(node, this, opts || {});
        const what = UNSUPPORTED[node.type] || `o nó "${node.type}"`;
        throw this.error(`Construção não suportada: ${what}`, node);
    }

    /** Gera uma expressão Rust que produz um JsVar. */
    visitExpr(node, opts) {
        return this.visit(node, opts);
    }

    /** Referência `&expr` para passar a funções do runtime. */
    ref(node) {
        if (node && node.type === 'Identifier') {
            const info = this.lookup(node.name);
            if (info) return `&${info.rust}`;
        }
        if (node && node.type === 'ThisExpression') {
            const info = this.lookup('%this');
            if (info) return `&${info.rust}`;
        }
        return `&${this.visitExpr(node)}`;
    }

    /**
     * A variável `node` precisa ter o valor "fotografado" agora? Isso é
     * necessário quando uma expressão avaliada depois dela pode alterá-la:
     * em `i + i++` ou `total + inc()`, o JS lê `i`/`total` antes do lado
     * direito, mas `&variavel` só seria lido pelo runtime no final.
     */
    needsSnapshot(node, later) {
        return node && node.type === 'Identifier' && !!this.lookup(node.name) && later.some(hasSideEffects);
    }

    /** Como `ref`, mas copia a variável se `later` puder alterá-la. */
    refSnap(node, later) {
        if (this.needsSnapshot(node, later)) return `&rt::copy(&${this.lookup(node.name).rust})`;
        return this.ref(node);
    }

    /** Como `visitExpr`, mas copia a variável se `later` puder alterá-la. */
    valueSnap(node, later, opts) {
        if (this.needsSnapshot(node, later)) return `rt::copy(&${this.lookup(node.name).rust})`;
        return this.visitExpr(node, opts);
    }

    /** Referências para uma lista de operandos avaliados da esquerda para a direita. */
    refList(nodes) {
        return nodes.map((n, i) => this.refSnap(n, nodes.slice(i + 1)));
    }

    /** Expressão booleana Rust para usar em if/while. */
    cond(node) {
        return `rt::is_truthy(${this.ref(node)})`;
    }

    visitStatement(node) {
        return this.visit(node);
    }

    /**
     * Gera uma lista de comandos de um escopo (programa, função ou bloco),
     * fazendo o "hoisting" de funções declaradas e das variáveis que são
     * usadas por closures antes de serem declaradas.
     */
    emitStatements(stmts, opts = {}) {
        // Nomes let/const/class deste escopo, para diferenciar "não declarada"
        // de "usada antes da declaração" nas mensagens de erro.
        const scope = this.context.currentScope();
        scope.lexicalNames = new Set([...(scope.lexicalNames || []), ...this.allLexicalNames(stmts)]);
        const lines = this.emitHoisting(stmts, opts);
        for (const stmt of stmts) {
            if (stmt.type === 'FunctionDeclaration') continue;
            const code = this.visitStatement(stmt);
            if (code) lines.push(code);
        }
        return lines.join('\n');
    }

    /** Pré-declarações do início de um escopo (funções e variáveis içadas). */
    emitHoisting(stmts, opts = {}) {
        const lines = [];
        const hoisted = opts.hoistAll ? this.allLexicalNames(stmts) : computeHoisted(stmts);
        for (const stmt of stmts) {
            if (stmt.type === 'VariableDeclaration' && stmt.kind !== 'var') {
                for (const d of stmt.declarations) {
                    for (const name of patternNames(d.id)) {
                        if (hoisted.has(name) && !this.context.currentScope().vars.has(name)) {
                            const rust = this.declare(name, stmt.kind === 'const' ? 'let' : stmt.kind, { hoisted: true });
                            lines.push(`let ${rust} = rt::new_undefined();`);
                        }
                    }
                }
            } else if (stmt.type === 'ClassDeclaration' && hoisted.has(stmt.id.name)) {
                const rust = this.declare(stmt.id.name, 'class', { hoisted: true });
                lines.push(`let ${rust} = rt::new_undefined();`);
            }
        }
        const fdecls = stmts.filter(s => s.type === 'FunctionDeclaration');
        for (const f of fdecls) {
            const rust = this.declare(f.id.name, 'function', { hoisted: true });
            lines.push(`let ${rust} = rt::new_undefined();`);
        }
        for (const f of fdecls) {
            const rust = this.lookup(f.id.name).rust;
            lines.push(`// function ${f.id.name}`);
            lines.push(`rt::assign(&${rust}, &${this.functionExpr(f, f.id.name)});`);
        }
        return lines;
    }

    allLexicalNames(stmts) {
        const names = new Set();
        for (const s of stmts) {
            if (s.type === 'VariableDeclaration' && s.kind !== 'var') s.declarations.forEach(d => patternNames(d.id).forEach(n => names.add(n)));
            if (s.type === 'ClassDeclaration') names.add(s.id.name);
        }
        return names;
    }

    /** Bloco `{ ... }` com escopo próprio. */
    block(stmts, opts = {}) {
        this.pushScope('block');
        const body = this.emitStatements(stmts, opts);
        this.popScope();
        return `{\n${body}\n}`;
    }

    /** Corpo de um comando (if/while/for): sempre gera um bloco Rust. */
    bodyBlock(node) {
        if (node.type === 'BlockStatement') return this.block(node.body);
        return this.block([node]);
    }

    // ------------------------------------------------------------------
    // Funções e closures
    // ------------------------------------------------------------------

    /**
     * Lista de capturas de uma closure: cada variável externa usada pela
     * função é clonada (o Rc da célula) antes do `move`.
     */
    captureList(node, isArrow) {
        const names = referencedNames(node);
        const out = new Set();
        for (const name of names) {
            if (name === '%this') {
                if (isArrow) { const info = this.lookup('%this'); if (info) out.add(info.rust); }
                continue;
            }
            if (name === '%super') {
                const info = this.lookup('%super');
                if (info) out.add(info.rust);
                continue;
            }
            if (name === 'arguments' && !isArrow) continue;
            const info = this.lookup(name);
            if (info) out.add(info.rust);
        }
        // Métodos de classe precisam da superclasse e as arrow functions do `this`.
        return [...out];
    }

    wrapCaptures(captures, closure) {
        if (captures.length === 0) return closure;
        const clones = captures.map(c => `let ${c} = ${c}.clone();`).join(' ');
        return `{\n${clones}\n${closure}\n}`;
    }

    /**
     * Gera `rt::new_func("nome", move |this_, args| { ... })` (ou a variante
     * para arrow functions, métodos, generators e funções async).
     */
    functionExpr(node, name = '', opts = {}) {
        const isArrow = node.type === 'ArrowFunctionExpression';
        const isMethod = opts.method || node.type === 'ObjectMethod' || node.type === 'ClassMethod';
        if (node.async && node.generator) throw this.error('Construção não suportada: async generators (async function*)', node);
        if (node.kind === 'get' || node.kind === 'set') throw this.error('Construção não suportada: getters e setters (get/set)', node);

        // Expressão de função com nome (`function f() { ... f() ... }`):
        // o nome é visível dentro da própria função.
        if (node.type === 'FunctionExpression' && node.id && referencedNames(node.body).has(node.id.name) && !opts.selfBound) {
            this.pushScope('block');
            const rust = this.declare(node.id.name, 'const');
            const inner = this.functionExpr(node, name, { ...opts, selfBound: true });
            this.popScope();
            return `{ let ${rust} = rt::new_undefined(); rt::assign(&${rust}, &${inner}); ${rust} }`;
        }
        const captures = this.captureList(node, isArrow);
        const closure = this.closure(node, isArrow, opts);
        let ctor = 'rt::new_func';
        if (node.generator) ctor = 'rt::new_generator_func';
        else if (node.async) ctor = 'rt::new_async_func';
        else if (isArrow) ctor = 'rt::new_arrow';
        else if (isMethod) ctor = 'rt::new_method';
        return `${ctor}(${JSON.stringify(name || '')}, ${this.wrapCaptures(captures, closure)})`;
    }

    /** Apenas a closure Rust `move |this_, args| -> JsVar { ... }`. */
    closure(node, isArrow, opts = {}) {
        this.context.pushFn({ isArrow, isAsync: !!node.async, isGenerator: !!node.generator, node });
        this.pushScope('function');
        const lines = [];
        if (!isArrow) {
            this.declare('%this', 'this', { rustName: 'this_' });
            if (referencedNames(node.body).has('arguments')) {
                this.declare('arguments', 'var', { rustName: 'arguments_' });
                lines.push('let arguments_ = rt::new_array(args.clone());');
            }
        }
        if (opts.prologue) lines.push(...opts.prologue(this));
        node.params.forEach((p, i) => lines.push(this.bindParam(p, i)));

        let body;
        if (node.body.type === 'BlockStatement') {
            const stmts = node.body.body;
            const vars = collectVarNames(stmts);
            for (const v of vars) {
                if (!this.context.currentScope().vars.has(v)) {
                    const rust = this.declare(v, 'var', { hoisted: true });
                    lines.push(`let ${rust} = rt::new_undefined();`);
                }
            }
            if (opts.bodyPrefix) lines.push(...opts.bodyPrefix(this));
            body = this.emitStatements(stmts);
            if (opts.bodySuffix) body += '\n' + opts.bodySuffix(this);
            const last = stmts[stmts.length - 1];
            if (!last || !alwaysExits(last) || opts.bodySuffix) body += `\n${opts.returnThis ? 'this_' : 'rt::new_undefined()'}`;
        } else {
            body = this.visitExpr(node.body);
        }
        this.popScope();
        this.context.popFn();
        // Arrow functions ignoram o `this` recebido. O nome começa com "__",
        // prefixo que nunca é usado por variáveis do usuário (ver rustIdent),
        // para não esconder uma variável JS chamada `_this`.
        const thisParam = isArrow ? '__this_ignorado' : 'this_';
        const pre = lines.length ? lines.join('\n') + '\n' : '';
        return `move |${thisParam}: JsVar, args: Vec<JsVar>| -> JsVar {\n${pre}${body}\n}`;
    }

    bindParam(p, i) {
        if (p.type === 'Identifier') {
            const rust = this.declare(p.name, 'param');
            return `let ${rust} = rt::arg(&args, ${i});`;
        }
        if (p.type === 'RestElement') {
            return this.bindPattern(p.argument, `rt::rest_args(&args, ${i})`, 'let');
        }
        return this.bindPattern(p, `rt::arg(&args, ${i})`, 'let');
    }

    // ------------------------------------------------------------------
    // Desestruturação
    // ------------------------------------------------------------------

    /**
     * Liga um padrão (identificador, {a, b}, [x, y], valor padrão) ao valor
     * dado. `mode` é 'let'/'const'/'var' (declaração) ou 'assign'.
     */
    bindPattern(pattern, valueCode, mode) {
        switch (pattern.type) {
            case 'Identifier': return this.bindName(pattern, valueCode, mode);
            case 'MemberExpression': {
                if (mode !== 'assign') throw this.error('Padrão de declaração inválido', pattern);
                const obj = this.visitExpr(pattern.object);
                if (pattern.computed) return `rt::set_key(&${obj}, &${this.visitExpr(pattern.property)}, &${valueCode});`;
                return `rt::set(&${obj}, ${JSON.stringify(pattern.property.name)}, &${valueCode});`;
            }
            case 'AssignmentPattern': {
                const tmp = this.uid('__v');
                // storedValue copia o valor padrão (em `function f(a, b = a)`,
                // `b` não pode ser a mesma célula de `a`).
                const def = storedValue(pattern.right, this, pattern.left.name);
                const val = `{ let ${tmp} = ${valueCode}; if rt::is_undefined(&${tmp}) { ${def} } else { ${tmp} } }`;
                return this.bindPattern(pattern.left, val, mode);
            }
            case 'ObjectPattern': {
                const tmp = this.uid('__obj');
                const lines = [`let ${tmp} = ${valueCode};`];
                const used = [];
                for (const prop of pattern.properties) {
                    if (prop.type === 'RestElement') {
                        const keys = used.map(k => JSON.stringify(k)).join(', ');
                        lines.push(this.bindPattern(prop.argument, `rt::object_rest(&${tmp}, &[${keys}])`, mode));
                        continue;
                    }
                    // rt::get devolve a célula da própria propriedade: a variável
                    // recebe uma cópia, senão `x = 5` alteraria também `obj.x`.
                    let getter;
                    if (prop.computed) {
                        getter = `rt::copy(&rt::get_key(&${tmp}, &${this.visitExpr(prop.key)}))`;
                    } else {
                        const key = prop.key.type === 'Identifier' ? prop.key.name : String(prop.key.value);
                        used.push(key);
                        getter = `rt::copy(&rt::get(&${tmp}, ${JSON.stringify(key)}))`;
                    }
                    lines.push(this.bindPattern(prop.value, getter, mode));
                }
                return lines.join('\n');
            }
            case 'ArrayPattern': {
                const tmp = this.uid('__lista');
                const lines = [`let ${tmp}: Vec<JsVar> = rt::iter_values(&${valueCode});`];
                pattern.elements.forEach((el, i) => {
                    if (!el) return;
                    if (el.type === 'RestElement') lines.push(this.bindPattern(el.argument, `rt::array_rest(&${tmp}, ${i})`, mode));
                    else lines.push(this.bindPattern(el, `rt::copy(&rt::list_get(&${tmp}, ${i}))`, mode));
                });
                return lines.join('\n');
            }
            default:
                throw this.error(`Padrão de desestruturação não suportado: ${pattern.type}`, pattern);
        }
    }

    bindName(id, valueCode, mode) {
        const name = id.name;
        if (mode === 'assign') {
            const info = this.lookup(name);
            if (!info) throw this.undeclaredError(name, id, true);
            if (info.kind === 'const') throw this.error(`Atribuição a uma constante: '${name}'`, id);
            return `rt::assign(&${info.rust}, &${valueCode});`;
        }
        const scope = this.context.currentScope();
        const existing = scope.vars.get(name);
        if (existing && existing.hoisted) {
            if (mode === 'const') existing.kind = 'const';
            return `rt::assign(&${existing.rust}, &${valueCode});`;
        }
        if (mode === 'var') {
            const info = this.lookup(name);
            if (info) return `rt::assign(&${info.rust}, &${valueCode});`;
        }
        const rust = this.declare(name, mode);
        return `let ${rust} = ${valueCode};`;
    }

    // ------------------------------------------------------------------
    // Controle de fluxo: break / continue / return através de blocos try
    // ------------------------------------------------------------------

    /** Código para `break` / `continue` (com ou sem rótulo). */
    jump(kind, jsLabel, node) {
        const labels = this.fn.labels;
        let idx = -1;
        for (let i = labels.length - 1; i >= 0; i--) {
            const l = labels[i];
            if (jsLabel) {
                if (l.jsLabels.includes(jsLabel)) { idx = i; break; }
            } else if (kind === 'break' ? (l.kind === 'loop' || l.kind === 'switch') : l.kind === 'loop') {
                idx = i; break;
            }
        }
        if (idx < 0) {
            const what = kind === 'break' ? 'break' : 'continue';
            throw this.error(jsLabel ? `Rótulo não encontrado: ${jsLabel}` : `'${what}' fora de um laço${kind === 'break' ? ' ou switch' : ''}`, node);
        }
        if (kind === 'continue' && labels[idx].kind !== 'loop') throw this.error(`'continue' com rótulo que não é de um laço: ${jsLabel}`, node);
        return this.jumpTo(kind, idx);
    }

    jumpTo(kind, idx) {
        const frames = this.fn.tryFrames;
        const top = frames[frames.length - 1];
        if (top && idx < top.labelDepth) {
            const id = ++this.counter;
            top.jumps.push({ id, kind, idx });
            return `return rt::Flow::Jump(${id})`;
        }
        const entry = this.fn.labels[idx];
        if (kind === 'break') {
            entry.usedBreak = true;
            return `break ${entry.breakLabel}`;
        }
        entry.usedContinue = true;
        return entry.continueIsBreak ? `break ${entry.continueLabel}` : `continue ${entry.continueLabel}`;
    }

    emitReturn(valueCode) {
        const frames = this.fn.tryFrames;
        if (frames.length > 0) {
            frames[frames.length - 1].usesReturn = true;
            return `return rt::Flow::Return(${valueCode})`;
        }
        return `return ${valueCode}`;
    }

    // ------------------------------------------------------------------
    // Programa
    // ------------------------------------------------------------------

    processAst(programNode) {
        if (!programNode || !programNode.body) return '';
        this.context.pushFn({ isArrow: false, isTopLevel: true });
        this.pushScope('program');
        this.declare('%this', 'this', { rustName: 'this_' });
        const lines = ['let this_ = rt::new_undefined();'];
        for (const v of collectVarNames(programNode.body)) {
            const rust = this.declare(v, 'var', { hoisted: true });
            lines.push(`let ${rust} = rt::new_undefined();`);
        }
        lines.push(this.emitStatements(programNode.body));
        this.popScope();
        this.context.popFn();
        return this.generateFinalCode(lines.join('\n'));
    }

    generateFinalCode(body) {
        const code = [
            '// Gerado por Transpilador JS->Rust',
            '#![allow(warnings)]',
            'mod runtime;',
            'use runtime as rt;',
            'use runtime::JsVar;',
            '',
            'fn main() {',
            'rt::run_main(|| {',
            body,
            '});',
            '}',
            '',
        ].join('\n');
        return reindent(code);
    }
}

module.exports = RustTranspiler;
