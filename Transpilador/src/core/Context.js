const { rustIdent } = require('../utils/formatters');

/**
 * Estado da geração de código: pilha de escopos (variáveis visíveis),
 * pilha de contextos de função (rótulos de laços e blocos try ativos) e
 * pilha de classes sendo geradas (usada por `super(...)` para inicializar
 * os campos de instância).
 */
class Context {
    constructor() {
        this.scopes = [];
        this.fns = [];
        this.classes = [];
    }

    /** Classe sendo gerada no momento (a mais interna), ou undefined. */
    get currentClass() {
        return this.classes[this.classes.length - 1];
    }

    pushScope(kind) {
        const scope = { kind, vars: new Map() };
        this.scopes.push(scope);
        return scope;
    }

    popScope() {
        this.scopes.pop();
    }

    currentScope() {
        return this.scopes[this.scopes.length - 1];
    }

    /** Declara um nome JS no escopo atual e retorna o nome Rust usado. */
    declare(name, kind, opts = {}) {
        const rust = opts.rustName || rustIdent(name);
        const info = { name, rust, kind, hoisted: !!opts.hoisted };
        this.currentScope().vars.set(name, info);
        return rust;
    }

    lookup(name) {
        for (let i = this.scopes.length - 1; i >= 0; i--) {
            const info = this.scopes[i].vars.get(name);
            if (info) return info;
        }
        return null;
    }

    pushFn(opts) {
        this.fns.push({ ...opts, labels: [], tryFrames: [] });
    }

    popFn() {
        this.fns.pop();
    }

    get fn() {
        return this.fns[this.fns.length - 1];
    }
}

module.exports = Context;
