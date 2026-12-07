const { patternNames, functionsIn, referencedNames } = require('../core/analysis');

/** Registra um laço/switch/bloco rotulado na pilha de rótulos da função. */
function pushLabel(t, kind, jsLabels, continueIsBreak) {
    const n = t.uid('');
    const entry = {
        kind,
        jsLabels: jsLabels || [],
        breakLabel: `'${kind === 'switch' ? 'sw' : kind === 'block' ? 'b' : 'l'}${n}`,
        continueLabel: continueIsBreak ? `'c${n}` : `'l${n}`,
        continueIsBreak,
        usedBreak: false,
        usedContinue: false,
    };
    t.fn.labels.push(entry);
    return entry;
}

function popLabel(t) {
    return t.fn.labels.pop();
}

function labelPrefix(entry) {
    return entry.usedBreak || (entry.usedContinue && !entry.continueIsBreak) ? `${entry.breakLabel}: ` : '';
}

/** Corpo de laço; com `continue` usado vira um bloco rotulado `'c1: { ... }`. */
function loopBody(entry, bodyCode) {
    if (entry.continueIsBreak && entry.usedContinue) return `${entry.continueLabel}: ${bodyCode}`;
    return bodyCode;
}

/** Variável do laço `for...of` / `for...in`. */
function bindLoopVar(left, valueCode, t) {
    if (left.type === 'VariableDeclaration') {
        const decl = left.declarations[0];
        return t.bindPattern(decl.id, `rt::copy(&${valueCode})`, left.kind);
    }
    return t.bindPattern(left, `rt::copy(&${valueCode})`, 'assign');
}

function forInOf(node, t, opts, iterCode) {
    const entry = pushLabel(t, 'loop', opts.labels, false);
    const item = t.uid('__item');
    t.pushScope('block');
    const binding = bindLoopVar(node.left, item, t);
    const stmts = node.body.type === 'BlockStatement' ? node.body.body : [node.body];
    const body = t.emitStatements(stmts);
    t.popScope();
    popLabel(t);
    return `${labelPrefix(entry)}for ${item} in ${iterCode} {\n${binding}\n${body}\n}`;
}

/** Gera o comando try/catch/finally usando rt::try_block. */
function tryStatement(node, t) {
    const id = t.uid('');
    const r = `__resultado${id}`;
    const f = `__fluxo${id}`;
    const e = `__erro${id}`;
    const frames = t.fn.tryFrames;

    const newFrame = () => ({ labelDepth: t.fn.labels.length, jumps: [], usesReturn: false });

    const tryFrame = newFrame();
    frames.push(tryFrame);
    const tryBody = t.block(node.block.body);
    frames.pop();

    const handlerBody = (errVar) => {
        t.pushScope('block');
        let bind = '';
        const param = node.handler.param;
        if (param) {
            if (param.type === 'Identifier') {
                const rust = t.declare(param.name, 'let');
                bind = `let ${rust} = ${errVar};`;
            } else {
                bind = t.bindPattern(param, errVar, 'let');
            }
        }
        const body = t.emitStatements(node.handler.body.body);
        t.popScope();
        return `${bind}\n${body}\nrt::Flow::Normal`;
    };

    const lines = [
        '{',
        `let ${r} = rt::try_block(|| {`,
        tryBody,
        'rt::Flow::Normal',
        '});',
    ];
    const frameList = [tryFrame];
    if (node.handler && !node.finalizer) {
        // Sem finally, o catch executa diretamente no braço do match.
        lines.push(`let ${f} = match ${r} {`, 'Ok(f) => f,', `Err(${e}) => {\n${handlerBody(e)}\n}`, '};');
    } else {
        // Com finally: o try (e o catch) produzem um Result; o finally executa
        // uma única vez e só depois o erro pendente é relançado ou o desvio
        // pendente (return/break/continue) é aplicado.
        if (node.handler) {
            const handlerFrame = newFrame();
            frames.push(handlerFrame);
            const hb = handlerBody(`${e}.clone()`);
            frames.pop();
            frameList.push(handlerFrame);
            lines.push(`let ${r} = match ${r} {`, 'Ok(f) => Ok(f),', `Err(${e}) => rt::try_block(|| {\n${hb}\n}),`, '};');
        }
        lines.push(t.block(node.finalizer.body));
        lines.push(`let ${f} = match ${r} {`, 'Ok(f) => f,', `Err(${e}) => rt::throw(&${e}),`, '};');
    }

    // Desvios (return/break/continue) que saíram de dentro do try
    const arms = [];
    if (frameList.some(fr => fr.usesReturn)) arms.push(`rt::Flow::Return(v) => ${t.emitReturn('v')},`);
    for (const fr of frameList) {
        for (const j of fr.jumps) arms.push(`rt::Flow::Jump(${j.id}) => ${t.jumpTo(j.kind, j.idx)},`);
    }
    if (arms.length) lines.push(`match ${f} {`, ...arms, '_ => {}', '}');
    lines.push('}');
    return lines.join('\n');
}

module.exports = {
    BlockStatement(node, t) {
        return t.block(node.body);
    },

    EmptyStatement() {
        return '';
    },

    ExpressionStatement(node, t) {
        return `${t.visitExpr(node.expression)};`;
    },

    IfStatement(node, t) {
        let code = `if ${t.cond(node.test)} ${t.bodyBlock(node.consequent)}`;
        if (node.alternate) {
            const alt = node.alternate.type === 'IfStatement' ? t.visitStatement(node.alternate) : t.bodyBlock(node.alternate);
            code += ` else ${alt}`;
        }
        return code;
    },

    WhileStatement(node, t, opts) {
        const entry = pushLabel(t, 'loop', opts.labels, false);
        const test = t.cond(node.test);
        const body = t.bodyBlock(node.body);
        popLabel(t);
        return `${labelPrefix(entry)}while ${test} ${body}`;
    },

    DoWhileStatement(node, t, opts) {
        const entry = pushLabel(t, 'loop', opts.labels, true);
        const body = t.bodyBlock(node.body);
        const test = t.cond(node.test);
        popLabel(t);
        return `${labelPrefix(entry)}loop {\n${loopBody(entry, body)}\nif !${test} { break; }\n}`;
    },

    ForStatement(node, t, opts) {
        t.pushScope('block');
        let init = '';
        let loopVars = [];
        if (node.init) {
            if (node.init.type === 'VariableDeclaration') {
                init = t.visitStatement(node.init);
                if (node.init.kind !== 'var') loopVars = node.init.declarations.flatMap(d => patternNames(d.id));
            } else {
                init = `${t.visitExpr(node.init)};`;
            }
        }
        // Variáveis `let` do for capturadas por closures ganham uma cópia por iteração.
        const fns = functionsIn(node.body);
        const perIteration = loopVars.filter(n => fns.some(f => referencedNames(f).has(n)));

        const entry = pushLabel(t, 'loop', opts.labels, true);
        const test = node.test ? t.cond(node.test) : null;
        let body = t.bodyBlock(node.body);
        const update = node.update ? `${t.visitExpr(node.update)};` : '';
        popLabel(t);
        body = loopBody(entry, body);
        if (perIteration.length) {
            const outer = perIteration.map(n => t.lookup(n).rust);
            const pre = outer.map(r => `let __externo_${r} = ${r}.clone();\nlet ${r} = rt::copy(&__externo_${r});`).join('\n');
            const post = outer.map(r => `rt::assign(&__externo_${r}, &${r});`).join('\n');
            body = `{\n${pre}\n${body}\n${post}\n}`;
        }
        t.popScope();
        const head = test ? `while ${test}` : 'loop';
        return `{\n${init}\n${labelPrefix(entry)}${head} {\n${body}\n${update}\n}\n}`;
    },

    ForOfStatement(node, t, opts) {
        if (node.await) throw t.error('Construção não suportada: for await...of', node);
        return forInOf(node, t, opts, `rt::iter(${t.ref(node.right)})`);
    },

    ForInStatement(node, t, opts) {
        return forInOf(node, t, opts, `rt::for_in_keys(${t.ref(node.right)})`);
    },

    BreakStatement(node, t) {
        return `${t.jump('break', node.label && node.label.name, node)};`;
    },

    ContinueStatement(node, t) {
        return `${t.jump('continue', node.label && node.label.name, node)};`;
    },

    LabeledStatement(node, t, opts) {
        const labels = [...(opts.labels || []), node.label.name];
        const body = node.body;
        if (['ForStatement', 'WhileStatement', 'DoWhileStatement', 'ForOfStatement', 'ForInStatement', 'LabeledStatement'].includes(body.type)) {
            return t.visit(body, { labels });
        }
        const entry = pushLabel(t, 'block', labels, false);
        const code = t.bodyBlock(body);
        popLabel(t);
        return `${entry.usedBreak ? `${entry.breakLabel}: ` : ''}${code}`;
    },

    SwitchStatement(node, t, opts) {
        const id = t.uid('');
        const d = `__valor${id}`;
        const c = `__caso${id}`;
        const disc = t.visitExpr(node.discriminant);
        const n = node.cases.length;
        const defaultIdx = node.cases.findIndex(k => !k.test);
        const tests = [];
        node.cases.forEach((k, i) => {
            if (k.test) tests.push(`if rt::strict_equals(&${d}, ${t.ref(k.test)}) { ${i} }`);
        });
        const selector = tests.length
            ? `${tests.join(' else ')} else { ${defaultIdx >= 0 ? defaultIdx : n} }`
            : `${defaultIdx >= 0 ? defaultIdx : n}`;

        const entry = pushLabel(t, 'switch', opts.labels, false);
        t.pushScope('block');
        const all = node.cases.flatMap(k => k.consequent);
        const lines = t.emitHoisting(all, { hoistAll: true });
        node.cases.forEach((k, i) => {
            const stmts = k.consequent.filter(s => s.type !== 'FunctionDeclaration').map(s => t.visitStatement(s)).filter(Boolean);
            if (stmts.length) lines.push(`if ${c} <= ${i} {\n${stmts.join('\n')}\n}`);
        });
        t.popScope();
        popLabel(t);
        return `${entry.breakLabel}: {\nlet ${d} = ${disc};\nlet ${c}: usize = ${selector};\n${lines.join('\n')}\n}`;
    },

    ReturnStatement(node, t) {
        if (t.fn.isTopLevel) throw t.error("'return' fora de uma função", node);
        const arg = node.argument ? t.visitExpr(node.argument) : 'rt::new_undefined()';
        return `${t.emitReturn(arg)};`;
    },

    ThrowStatement(node, t) {
        return `rt::throw(${t.ref(node.argument)});`;
    },

    TryStatement(node, t) {
        return tryStatement(node, t);
    },
};
