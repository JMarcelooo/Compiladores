// =====================================================================
// ANALISADOR SINTÁTICO (descendente recursivo)
//
// Recebe a lista de tokens do analisador léxico e monta a árvore
// sintática abstrata (AST). Cada regra da gramática (ver
// a seção 4.1 de docs/DOCUMENTACAO.md) vira um método "analisarXxx" que consome os tokens
// daquela construção e retorna o nó correspondente.
//
// Os nós seguem o formato ESTree (o mesmo usado por ferramentas de
// JavaScript como o Babel): { type: 'IfStatement', test, consequent, ... }
// e guardam a posição (linha/coluna) para as mensagens de erro.
// =====================================================================

const { TipoToken } = require('../lexico/tokens');
const { analisarLexico } = require('../lexico/Lexer');
const { ErroSintatico } = require('../core/errors');

/**
 * Precedência dos operadores binários (maior = liga mais forte).
 * Ex.: em `a + b * c`, `*` (11) é resolvido antes de `+` (10).
 */
const PRECEDENCIA = {
    '??': 1,
    '||': 2,
    '&&': 3,
    '|': 4,
    '^': 5,
    '&': 6,
    '==': 7, '!=': 7, '===': 7, '!==': 7,
    '<': 8, '>': 8, '<=': 8, '>=': 8, 'instanceof': 8, 'in': 8,
    '<<': 9, '>>': 9, '>>>': 9,
    '+': 10, '-': 10,
    '*': 11, '/': 11, '%': 11,
    '**': 12,
};

const OPERADORES_LOGICOS = new Set(['||', '&&', '??']);

const OPERADORES_ATRIBUICAO = new Set([
    '=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=',
]);

const OPERADORES_UNARIOS = new Set(['!', '-', '+', '~']);

/**
 * Para cada '(', '[' ou '{', a posição do token que o fecha. Calculado uma
 * única vez, permite decidir se `( ... )` é o início de uma arrow function
 * sem percorrer de novo os tokens a cada parêntese (o que seria O(n²) com
 * parênteses aninhados).
 */
function casarDelimitadores(tokens) {
    const fechamento = new Array(tokens.length);
    const pilha = [];
    tokens.forEach((t, k) => {
        if (t.tipo !== TipoToken.PONTUACAO) return;
        if (t.valor === '(' || t.valor === '[' || t.valor === '{') pilha.push(k);
        else if ((t.valor === ')' || t.valor === ']' || t.valor === '}') && pilha.length) fechamento[pilha.pop()] = k;
    });
    return fechamento;
}

class Parser {
    constructor(tokens) {
        this.tokens = tokens;
        this.fechamento = casarDelimitadores(tokens);
        this.pos = 0;
        this.anterior = null; // último token consumido
        // Contexto atual: dentro de função? generator? async?
        this.ctx = { emFuncao: false, emGenerator: false, emAsync: false };
    }

    // ==================================================================
    // Funções auxiliares
    // ==================================================================

    /** Token atual (sem consumir). */
    atual() { return this.tokens[this.pos]; }

    /** Token `n` posições à frente (lookahead). */
    espiar(n = 1) { return this.tokens[Math.min(this.pos + n, this.tokens.length - 1)]; }

    /** Consome e retorna o token atual. */
    consumir() {
        const t = this.tokens[this.pos];
        if (t.tipo !== TipoToken.FIM) this.pos++;
        this.anterior = t;
        return t;
    }

    ehPont(valor, token = this.atual()) {
        return token.tipo === TipoToken.PONTUACAO && token.valor === valor;
    }

    ehPalavra(valor, token = this.atual()) {
        return token.tipo === TipoToken.PALAVRA_RESERVADA && token.valor === valor;
    }

    ehIdent(token = this.atual(), valor) {
        return token.tipo === TipoToken.IDENTIFICADOR && (valor === undefined || token.valor === valor);
    }

    /**
     * `async` é palavra-chave apenas quando modifica algo na mesma linha
     * (`async function`, `async metodo()`, `async x => ...`); fora disso é
     * um nome comum: `const async = 1`.
     */
    ehAsyncModificador() {
        return this.ehIdent(this.atual(), 'async') && !this.espiar().quebraAntes;
    }

    /** `async function` (sem quebra de linha entre as duas palavras). */
    ehAsyncFunction() {
        return this.ehAsyncModificador() && this.ehPalavra('function', this.espiar());
    }

    /** Se o token atual for a pontuação dada, consome e retorna true. */
    aceitar(valor) {
        if (this.ehPont(valor)) {
            this.consumir();
            return true;
        }
        return false;
    }

    /** Exige a pontuação dada (ex.: ')'), senão gera erro sintático. */
    esperar(valor) {
        if (!this.ehPont(valor)) throw this.erro(`esperado '${valor}' mas foi encontrado ${this.descrever(this.atual())}`);
        return this.consumir();
    }

    esperarPalavra(valor) {
        if (!this.ehPalavra(valor)) throw this.erro(`esperado '${valor}' mas foi encontrado ${this.descrever(this.atual())}`);
        return this.consumir();
    }

    /** Depois de um item de lista: exige ',' ou o símbolo que fecha a lista. */
    esperarSeparador(fechamento) {
        if (this.ehPont(fechamento)) return;
        if (!this.ehPont(',')) throw this.erro(`esperado ',' ou '${fechamento}' mas foi encontrado ${this.descrever(this.atual())}`);
        this.consumir();
    }

    descrever(token) {
        switch (token.tipo) {
            case TipoToken.FIM: return 'o fim do arquivo';
            case TipoToken.STRING: return `a string ${JSON.stringify(token.valor)}`;
            case TipoToken.NUMERO: return `o número ${token.valor}`;
            case TipoToken.TEMPLATE_COMPLETO: case TipoToken.TEMPLATE_INICIO: return 'uma template string';
            case TipoToken.TEMPLATE_MEIO: case TipoToken.TEMPLATE_FIM: return "'}'";
            default: return `'${token.valor}'`;
        }
    }

    erro(mensagem, token = this.atual()) {
        return new ErroSintatico(mensagem, token.linha, token.coluna);
    }

    /** Cria um nó da AST que começa no token `inicio` e termina no último token consumido. */
    no(tipo, inicio, campos) {
        const fim = this.anterior || inicio;
        return {
            type: tipo,
            ...campos,
            start: inicio.inicio,
            end: fim.fim,
            loc: {
                start: { line: inicio.linha, column: inicio.coluna },
                end: { line: fim.linha, column: fim.coluna },
            },
        };
    }

    /**
     * Inserção automática de ponto e vírgula (ASI): o ';' é opcional se o
     * próximo token for '}', o fim do arquivo, ou estiver em outra linha.
     */
    consumirPontoEVirgula() {
        if (this.aceitar(';')) return;
        const t = this.atual();
        if (this.ehPont('}') || t.tipo === TipoToken.FIM || t.quebraAntes) return;
        throw this.erro(`esperado ';' mas foi encontrado ${this.descrever(t)}`);
    }

    /** Executa `fn` com um contexto (função/generator/async) temporário. */
    comContexto(ctx, fn) {
        const antigo = this.ctx;
        this.ctx = { ...antigo, ...ctx };
        try {
            return fn();
        } finally {
            this.ctx = antigo;
        }
    }

    // ==================================================================
    // Programa e comandos
    // ==================================================================

    // Programa -> Comando* FIM
    analisarPrograma() {
        const inicio = this.atual();
        const body = [];
        while (this.atual().tipo !== TipoToken.FIM) body.push(this.analisarComando());
        const programa = this.no('Program', inicio, { sourceType: 'script', body });
        this.verificarInicializadoresSobrando(programa);
        return programa;
    }

    /**
     * `{ a = 1 }` só é válido quando o objeto vira um padrão de
     * desestruturação (`({ a = 1 } = obj)`). Como isso só é conhecido depois
     * de ler o `=` seguinte, o objeto é lido com o inicializador e, ao final,
     * qualquer um que tenha sobrado em um objeto literal é um erro.
     */
    verificarInicializadoresSobrando(no) {
        if (Array.isArray(no)) {
            no.forEach(n => this.verificarInicializadoresSobrando(n));
            return;
        }
        if (!no || typeof no !== 'object' || typeof no.type !== 'string') return;
        if (no.type === 'ObjectExpression') {
            for (const p of no.properties) {
                if (p.type === 'ObjectProperty' && p.value.type === 'AssignmentPattern') {
                    throw this.erroNo("'=' em um objeto literal só é permitido em desestruturação; use ':' para definir o valor da propriedade", p.value);
                }
            }
        }
        for (const chave of Object.keys(no)) {
            if (chave !== 'loc' && chave !== 'extra') this.verificarInicializadoresSobrando(no[chave]);
        }
    }

    // Comando -> Bloco | Declaração | If | While | DoWhile | For | Switch | Try
    //          | Return | Break | Continue | Throw | Rotulado | ';' | ExpressãoComando
    analisarComando() {
        const t = this.atual();
        if (this.ehPont('{')) return this.analisarBloco();
        if (this.ehPont(';')) {
            this.consumir();
            return this.no('EmptyStatement', t, {});
        }
        if (t.tipo === TipoToken.PALAVRA_RESERVADA) {
            switch (t.valor) {
                case 'var': case 'let': case 'const': {
                    const decl = this.analisarDeclaracaoVariavel(false);
                    this.consumirPontoEVirgula();
                    decl.end = this.anterior.fim;
                    return decl;
                }
                case 'function': return this.analisarFuncao(true, false);
                case 'class': return this.analisarClasse(true);
                case 'if': return this.analisarIf();
                case 'while': return this.analisarWhile();
                case 'do': return this.analisarDoWhile();
                case 'for': return this.analisarFor();
                case 'switch': return this.analisarSwitch();
                case 'try': return this.analisarTry();
                case 'return': return this.analisarReturn();
                case 'break': case 'continue': return this.analisarDesvio();
                case 'throw': return this.analisarThrow();
                case 'debugger':
                    this.consumir();
                    this.consumirPontoEVirgula();
                    return this.no('DebuggerStatement', t, {});
                case 'with': throw this.erro("o comando 'with' não é suportado");
                case 'import': case 'export': throw this.erro('módulos (import/export) não são suportados');
                default: break;
            }
        }
        // async function nome() { ... }
        if (this.ehAsyncFunction()) {
            this.consumir();
            return this.analisarFuncao(true, true, t);
        }
        // Comando rotulado:  rotulo: for (...) { ... }
        if (this.ehIdent(t) && this.ehPont(':', this.espiar())) {
            const label = this.analisarIdentificador();
            this.consumir(); // ':'
            const body = this.analisarComando();
            return this.no('LabeledStatement', t, { label, body });
        }
        // ExpressãoComando -> Expressão ';'
        const expression = this.analisarExpressao();
        this.consumirPontoEVirgula();
        return this.no('ExpressionStatement', t, { expression });
    }

    // Bloco -> '{' Comando* '}'
    analisarBloco() {
        const inicio = this.esperar('{');
        const body = [];
        while (!this.ehPont('}')) {
            if (this.atual().tipo === TipoToken.FIM) throw this.erro("esperado '}' para fechar o bloco");
            body.push(this.analisarComando());
        }
        this.esperar('}');
        return this.no('BlockStatement', inicio, { body });
    }

    // DeclaraçãoVariável -> ('var' | 'let' | 'const') Declarador (',' Declarador)*
    // Declarador -> Padrão ('=' Atribuição)?
    analisarDeclaracaoVariavel(semIn) {
        const inicio = this.consumir();
        const kind = inicio.valor;
        const declarations = [];
        do {
            const t = this.atual();
            const id = this.analisarPadrao();
            let init = null;
            if (this.aceitar('=')) init = this.analisarAtribuicao(semIn);
            declarations.push(this.no('VariableDeclarator', t, { id, init }));
        } while (this.aceitar(','));
        return this.no('VariableDeclaration', inicio, { kind, declarations });
    }

    // If -> 'if' '(' Expressão ')' Comando ('else' Comando)?
    analisarIf() {
        const inicio = this.consumir();
        this.esperar('(');
        const test = this.analisarExpressao();
        this.esperar(')');
        const consequent = this.analisarComando();
        let alternate = null;
        if (this.ehPalavra('else')) {
            this.consumir();
            alternate = this.analisarComando();
        }
        return this.no('IfStatement', inicio, { test, consequent, alternate });
    }

    // While -> 'while' '(' Expressão ')' Comando
    analisarWhile() {
        const inicio = this.consumir();
        this.esperar('(');
        const test = this.analisarExpressao();
        this.esperar(')');
        const body = this.analisarComando();
        return this.no('WhileStatement', inicio, { test, body });
    }

    // DoWhile -> 'do' Comando 'while' '(' Expressão ')' ';'?
    analisarDoWhile() {
        const inicio = this.consumir();
        const body = this.analisarComando();
        this.esperarPalavra('while');
        this.esperar('(');
        const test = this.analisarExpressao();
        this.esperar(')');
        this.aceitar(';');
        return this.no('DoWhileStatement', inicio, { body, test });
    }

    // For    -> 'for' '(' Início? ';' Expressão? ';' Expressão? ')' Comando
    // ForOf  -> 'for' '(' (Declaração | Alvo) 'of' Atribuição ')' Comando
    // ForIn  -> 'for' '(' (Declaração | Alvo) 'in' Expressão ')' Comando
    analisarFor() {
        const inicio = this.consumir();
        if (this.ehPalavra('await')) throw this.erro("'for await' não é suportado");
        this.esperar('(');
        let init = null;
        if (this.ehPont(';')) {
            // sem inicialização
        } else {
            let esquerda;
            if (this.ehPalavra('var') || this.ehPalavra('let') || this.ehPalavra('const')) {
                esquerda = this.analisarDeclaracaoVariavel(true);
            } else {
                esquerda = this.analisarExpressao(true);
            }
            const ehOf = this.ehIdent(this.atual(), 'of');
            if (ehOf || this.ehPalavra('in')) {
                this.consumir();
                if (esquerda.type === 'VariableDeclaration') {
                    if (esquerda.declarations.length !== 1 || esquerda.declarations[0].init) {
                        throw this.erro(`declaração inválida no for...${ehOf ? 'of' : 'in'}`, inicio);
                    }
                } else {
                    esquerda = this.paraPadrao(esquerda);
                }
                const right = ehOf ? this.analisarAtribuicao() : this.analisarExpressao();
                this.esperar(')');
                const body = this.analisarComando();
                return this.no(ehOf ? 'ForOfStatement' : 'ForInStatement', inicio, { left: esquerda, right, body, await: false });
            }
            init = esquerda;
        }
        this.esperar(';');
        const test = this.ehPont(';') ? null : this.analisarExpressao();
        this.esperar(';');
        const update = this.ehPont(')') ? null : this.analisarExpressao();
        this.esperar(')');
        const body = this.analisarComando();
        return this.no('ForStatement', inicio, { init, test, update, body });
    }

    // Switch -> 'switch' '(' Expressão ')' '{' Caso* '}'
    // Caso   -> 'case' Expressão ':' Comando* | 'default' ':' Comando*
    analisarSwitch() {
        const inicio = this.consumir();
        this.esperar('(');
        const discriminant = this.analisarExpressao();
        this.esperar(')');
        this.esperar('{');
        const cases = [];
        let temDefault = false;
        while (!this.aceitar('}')) {
            const t = this.atual();
            let test = null;
            if (this.ehPalavra('case')) {
                this.consumir();
                test = this.analisarExpressao();
            } else if (this.ehPalavra('default')) {
                if (temDefault) throw this.erro("mais de um 'default' no mesmo switch");
                temDefault = true;
                this.consumir();
            } else {
                throw this.erro(`esperado 'case' ou 'default' mas foi encontrado ${this.descrever(t)}`);
            }
            this.esperar(':');
            const consequent = [];
            while (!this.ehPalavra('case') && !this.ehPalavra('default') && !this.ehPont('}')) {
                if (this.atual().tipo === TipoToken.FIM) throw this.erro("esperado '}' para fechar o switch");
                consequent.push(this.analisarComando());
            }
            cases.push(this.no('SwitchCase', t, { test, consequent }));
        }
        return this.no('SwitchStatement', inicio, { discriminant, cases });
    }

    // Try -> 'try' Bloco ('catch' ('(' Padrão ')')? Bloco)? ('finally' Bloco)?
    analisarTry() {
        const inicio = this.consumir();
        const block = this.analisarBloco();
        let handler = null;
        let finalizer = null;
        if (this.ehPalavra('catch')) {
            const t = this.consumir();
            let param = null;
            if (this.aceitar('(')) {
                param = this.analisarPadrao();
                this.esperar(')');
            }
            const body = this.analisarBloco();
            handler = this.no('CatchClause', t, { param, body });
        }
        if (this.ehPalavra('finally')) {
            this.consumir();
            finalizer = this.analisarBloco();
        }
        if (!handler && !finalizer) throw this.erro("esperado 'catch' ou 'finally' depois do bloco try");
        return this.no('TryStatement', inicio, { block, handler, finalizer });
    }

    // Return -> 'return' Expressão? ';'
    analisarReturn() {
        const inicio = this.consumir();
        if (!this.ctx.emFuncao) throw this.erro("'return' fora de uma função", inicio);
        let argument = null;
        const t = this.atual();
        if (!this.ehPont(';') && !this.ehPont('}') && t.tipo !== TipoToken.FIM && !t.quebraAntes) {
            argument = this.analisarExpressao();
        }
        this.consumirPontoEVirgula();
        return this.no('ReturnStatement', inicio, { argument });
    }

    // Break -> 'break' Rótulo? ';'      Continue -> 'continue' Rótulo? ';'
    analisarDesvio() {
        const inicio = this.consumir();
        let label = null;
        if (this.ehIdent() && !this.atual().quebraAntes) label = this.analisarIdentificador();
        this.consumirPontoEVirgula();
        return this.no(inicio.valor === 'break' ? 'BreakStatement' : 'ContinueStatement', inicio, { label });
    }

    // Throw -> 'throw' Expressão ';'
    analisarThrow() {
        const inicio = this.consumir();
        if (this.atual().quebraAntes) throw this.erro("quebra de linha não permitida depois de 'throw'");
        const argument = this.analisarExpressao();
        this.consumirPontoEVirgula();
        return this.no('ThrowStatement', inicio, { argument });
    }

    // ==================================================================
    // Funções e classes
    // ==================================================================

    // Função -> 'async'? 'function' '*'? Identificador? '(' Parâmetros ')' Bloco
    analisarFuncao(ehDeclaracao, ehAsync, tokenInicio) {
        const inicio = tokenInicio || this.atual();
        this.esperarPalavra('function');
        const generator = this.aceitar('*');
        let id = null;
        if (this.ehIdent()) id = this.analisarIdentificador();
        else if (ehDeclaracao) throw this.erro('esperado o nome da função');
        const { params, body } = this.analisarCorpoDeFuncao(generator, ehAsync);
        return this.no(ehDeclaracao ? 'FunctionDeclaration' : 'FunctionExpression', inicio, {
            id, generator, async: ehAsync, params, body,
        });
    }

    analisarCorpoDeFuncao(generator, ehAsync) {
        return this.comContexto({ emFuncao: true, emGenerator: generator, emAsync: ehAsync }, () => {
            const params = this.analisarParametros();
            const body = this.analisarBloco();
            return { params, body };
        });
    }

    // Parâmetros -> '(' (Parâmetro (',' Parâmetro)*)? ')'
    // Parâmetro  -> '...' Padrão | Padrão ('=' Atribuição)?
    analisarParametros() {
        this.esperar('(');
        const params = [];
        while (!this.ehPont(')')) {
            const t = this.atual();
            if (this.aceitar('...')) {
                params.push(this.no('RestElement', t, { argument: this.analisarPadrao() }));
                if (!this.ehPont(')')) throw this.erro('o parâmetro rest (...) deve ser o último');
                break;
            }
            params.push(this.analisarPadraoComPadrao());
            this.esperarSeparador(')');
        }
        this.esperar(')');
        return params;
    }

    // Classe -> 'class' Identificador? ('extends' Expressão)? '{' Membro* '}'
    analisarClasse(ehDeclaracao) {
        const inicio = this.consumir();
        let id = null;
        if (this.ehIdent()) id = this.analisarIdentificador();
        else if (ehDeclaracao) throw this.erro('esperado o nome da classe');
        let superClass = null;
        if (this.ehPalavra('extends')) {
            this.consumir();
            superClass = this.analisarChamadaOuMembro();
        }
        const corpoInicio = this.esperar('{');
        const membros = [];
        while (!this.aceitar('}')) {
            if (this.aceitar(';')) continue;
            if (this.atual().tipo === TipoToken.FIM) throw this.erro("esperado '}' para fechar a classe");
            membros.push(this.analisarMembroDeClasse());
        }
        const body = this.no('ClassBody', corpoInicio, { body: membros });
        return this.no(ehDeclaracao ? 'ClassDeclaration' : 'ClassExpression', inicio, { id, superClass, body });
    }

    // Membro -> 'static'? ('get' | 'set' | 'async')? '*'? NomePropriedade
    //           ( '(' Parâmetros ')' Bloco  |  ('=' Atribuição)? ';' )
    analisarMembroDeClasse() {
        const inicio = this.atual();
        const proximoEhNome = () => !this.ehPont('(', this.espiar()) && !this.ehPont('=', this.espiar())
            && !this.ehPont(';', this.espiar()) && !this.ehPont('}', this.espiar());
        let ehStatic = false;
        if (this.ehIdent(this.atual(), 'static') && proximoEhNome()) {
            this.consumir();
            ehStatic = true;
        }
        let kind = 'method';
        let ehAsync = false;
        if ((this.ehIdent(this.atual(), 'get') || this.ehIdent(this.atual(), 'set')) && proximoEhNome()) {
            kind = this.consumir().valor;
        } else if (this.ehAsyncModificador() && proximoEhNome()) {
            this.consumir();
            ehAsync = true;
        }
        const generator = this.aceitar('*');
        if (this.ehPont('#')) throw this.erro('campos e métodos privados (#nome) não são suportados');
        const { key, computed } = this.analisarNomePropriedade();
        if (this.ehPont('(')) {
            const ehConstrutor = !ehStatic && !computed && key.type === 'Identifier' && key.name === 'constructor';
            if (ehConstrutor) kind = 'constructor';
            const { params, body } = this.analisarCorpoDeFuncao(generator, ehAsync);
            return this.no('ClassMethod', inicio, {
                kind, key, computed, static: ehStatic, generator, async: ehAsync, params, body,
            });
        }
        // Campo de classe: nome = valor;
        let value = null;
        if (this.aceitar('=')) {
            value = this.comContexto({ emFuncao: true, emGenerator: false, emAsync: false }, () => this.analisarAtribuicao());
        }
        this.consumirPontoEVirgula();
        return this.no('ClassProperty', inicio, { key, computed, static: ehStatic, value });
    }

    // NomePropriedade -> Identificador | PalavraReservada | String | Número | '[' Expressão ']'
    analisarNomePropriedade() {
        const t = this.atual();
        if (this.aceitar('[')) {
            const key = this.analisarAtribuicao();
            this.esperar(']');
            return { key, computed: true };
        }
        if (t.tipo === TipoToken.STRING) {
            this.consumir();
            return { key: this.no('StringLiteral', t, { value: t.valor }), computed: false };
        }
        if (t.tipo === TipoToken.NUMERO) {
            this.consumir();
            return { key: this.no('NumericLiteral', t, { value: t.valor }), computed: false };
        }
        if (t.tipo === TipoToken.IDENTIFICADOR || t.tipo === TipoToken.PALAVRA_RESERVADA) {
            this.consumir();
            return { key: this.no('Identifier', t, { name: t.valor }), computed: false };
        }
        throw this.erro(`esperado o nome de uma propriedade mas foi encontrado ${this.descrever(t)}`);
    }

    // ==================================================================
    // Padrões (alvos de declaração e desestruturação)
    // ==================================================================

    analisarIdentificador() {
        const t = this.atual();
        if (t.tipo === TipoToken.PALAVRA_RESERVADA) {
            throw this.erro(`'${t.valor}' é uma palavra reservada e não pode ser usada como nome`);
        }
        if (t.tipo !== TipoToken.IDENTIFICADOR) throw this.erro(`esperado um nome mas foi encontrado ${this.descrever(t)}`);
        this.consumir();
        return this.no('Identifier', t, { name: t.valor });
    }

    // Padrão -> Identificador | '[' ElementosPadrão ']' | '{' PropriedadesPadrão '}'
    analisarPadrao() {
        const inicio = this.atual();
        if (this.aceitar('[')) {
            const elements = [];
            while (!this.ehPont(']')) {
                if (this.ehPont(',')) {
                    this.consumir();
                    elements.push(null); // buraco: [a, , b]
                    continue;
                }
                const t = this.atual();
                if (this.aceitar('...')) {
                    elements.push(this.no('RestElement', t, { argument: this.analisarPadrao() }));
                    break;
                }
                elements.push(this.analisarPadraoComPadrao());
                this.esperarSeparador(']');
            }
            this.esperar(']');
            return this.no('ArrayPattern', inicio, { elements });
        }
        if (this.aceitar('{')) {
            const properties = [];
            while (!this.ehPont('}')) {
                const t = this.atual();
                if (this.aceitar('...')) {
                    properties.push(this.no('RestElement', t, { argument: this.analisarIdentificador() }));
                    break;
                }
                const { key, computed } = this.analisarNomePropriedade();
                let value;
                let shorthand = false;
                if (this.aceitar(':')) {
                    value = this.analisarPadraoComPadrao();
                } else {
                    if (computed || key.type !== 'Identifier') throw this.erro("esperado ':' na desestruturação");
                    if (t.tipo === TipoToken.PALAVRA_RESERVADA) throw this.erro(`'${key.name}' é uma palavra reservada e não pode ser usada como nome`, t);
                    shorthand = true;
                    value = this.no('Identifier', t, { name: key.name });
                    if (this.aceitar('=')) {
                        value = this.no('AssignmentPattern', t, { left: value, right: this.analisarAtribuicao() });
                    }
                }
                properties.push(this.no('ObjectProperty', t, { key, value, computed, shorthand }));
                this.esperarSeparador('}');
            }
            this.esperar('}');
            return this.no('ObjectPattern', inicio, { properties });
        }
        return this.analisarIdentificador();
    }

    // PadrãoComValorPadrão -> Padrão ('=' Atribuição)?
    analisarPadraoComPadrao() {
        const inicio = this.atual();
        const left = this.analisarPadrao();
        if (this.aceitar('=')) {
            return this.no('AssignmentPattern', inicio, { left, right: this.analisarAtribuicao() });
        }
        return left;
    }

    /**
     * Converte uma expressão já analisada em padrão de atribuição.
     * Ex.: em `[a, b] = [b, a]` o lado esquerdo foi lido como um array
     * literal e precisa virar um ArrayPattern.
     */
    paraPadrao(no) {
        switch (no.type) {
            case 'Identifier':
            case 'MemberExpression':
            case 'AssignmentPattern':
            case 'ArrayPattern':
            case 'ObjectPattern':
                return no;
            case 'ArrayExpression':
                return {
                    ...no,
                    type: 'ArrayPattern',
                    elements: no.elements.map(e => {
                        if (!e) return null;
                        if (e.type === 'SpreadElement') return { ...e, type: 'RestElement', argument: this.paraPadrao(e.argument) };
                        return this.paraPadrao(e);
                    }),
                };
            case 'ObjectExpression':
                return {
                    ...no,
                    type: 'ObjectPattern',
                    properties: no.properties.map(p => {
                        if (p.type === 'SpreadElement') return { ...p, type: 'RestElement', argument: this.paraPadrao(p.argument) };
                        if (p.type !== 'ObjectProperty') throw this.erroNo('alvo de desestruturação inválido', p);
                        return { ...p, value: this.paraPadrao(p.value) };
                    }),
                };
            case 'AssignmentExpression':
                if (no.operator !== '=') break;
                return { ...no, type: 'AssignmentPattern', left: this.paraPadrao(no.left), right: no.right, operator: undefined };
            default:
                break;
        }
        throw this.erroNo('alvo de atribuição inválido', no);
    }

    erroNo(mensagem, no) {
        return new ErroSintatico(mensagem, no.loc.start.line, no.loc.start.column);
    }

    // ==================================================================
    // Expressões (da menor para a maior precedência)
    // ==================================================================

    // Expressão -> Atribuição (',' Atribuição)*
    analisarExpressao(semIn = false) {
        const inicio = this.atual();
        const primeira = this.analisarAtribuicao(semIn);
        if (!this.ehPont(',')) return primeira;
        const expressions = [primeira];
        while (this.aceitar(',')) expressions.push(this.analisarAtribuicao(semIn));
        return this.no('SequenceExpression', inicio, { expressions });
    }

    // Atribuição -> ArrowFunction | Yield | Condicional (OperadorAtribuição Atribuição)?
    analisarAtribuicao(semIn = false) {
        if (this.ehPalavra('yield')) return this.analisarYield(semIn);
        if (this.ehArrowFunction()) return this.analisarArrowFunction(semIn);

        const inicio = this.atual();
        const esquerda = this.analisarCondicional(semIn);
        const op = this.atual();
        if (op.tipo === TipoToken.PONTUACAO && OPERADORES_ATRIBUICAO.has(op.valor)) {
            let left = esquerda;
            if (op.valor === '=' && (left.type === 'ArrayExpression' || left.type === 'ObjectExpression')) {
                left = this.paraPadrao(left);
            } else if (left.type !== 'Identifier' && left.type !== 'MemberExpression') {
                throw this.erro('alvo de atribuição inválido', inicio);
            }
            this.consumir();
            const right = this.analisarAtribuicao(semIn);
            return this.no('AssignmentExpression', inicio, { operator: op.valor, left, right });
        }
        return esquerda;
    }

    /**
     * Olha adiante (lookahead) para decidir se o que vem é uma arrow function:
     *   x => ...      (a, b) => ...      async x => ...      async (a) => ...
     */
    ehArrowFunction() {
        let i = this.pos;
        const tok = (k) => this.tokens[Math.min(k, this.tokens.length - 1)];
        const ehSeta = (t) => t.tipo === TipoToken.PONTUACAO && t.valor === '=>' && !t.quebraAntes;
        // `async x => ...` / `async (x) => ...`; em `async => ...` o próprio
        // `async` é o nome do parâmetro.
        if (this.ehIdent(tok(i), 'async') && !tok(i + 1).quebraAntes
            && (tok(i + 1).tipo === TipoToken.IDENTIFICADOR || this.ehPont('(', tok(i + 1)))) i++;
        if (tok(i).tipo === TipoToken.IDENTIFICADOR) return ehSeta(tok(i + 1));
        if (!this.ehPont('(', tok(i))) return false;
        // O ')' correspondente é seguido de '=>'?
        const k = this.fechamento[i];
        return k !== undefined && ehSeta(tok(k + 1));
    }

    // ArrowFunction -> 'async'? (Identificador | '(' Parâmetros ')') '=>' (Bloco | Atribuição)
    analisarArrowFunction(semIn) {
        const inicio = this.atual();
        let ehAsync = false;
        if (this.ehAsyncModificador() && !this.ehPont('=>', this.espiar())) {
            this.consumir();
            ehAsync = true;
        }
        let params;
        if (this.ehIdent()) params = [this.analisarIdentificador()];
        else params = this.comContexto({ emAsync: ehAsync }, () => this.analisarParametros());
        this.esperar('=>');
        return this.comContexto({ emFuncao: true, emGenerator: false, emAsync: ehAsync }, () => {
            if (this.ehPont('{')) {
                const body = this.analisarBloco();
                return this.no('ArrowFunctionExpression', inicio, { id: null, generator: false, async: ehAsync, params, body });
            }
            const body = this.analisarAtribuicao(semIn);
            return this.no('ArrowFunctionExpression', inicio, { id: null, generator: false, async: ehAsync, params, body });
        });
    }

    // Yield -> 'yield' ('*'? Atribuição)?
    analisarYield(semIn) {
        const inicio = this.atual();
        if (!this.ctx.emGenerator) throw this.erro("'yield' só pode ser usado dentro de funções generator (function*)");
        this.consumir();
        let delegate = false;
        let argument = null;
        const t = this.atual();
        if (!t.quebraAntes) {
            if (this.aceitar('*')) {
                delegate = true;
                argument = this.analisarAtribuicao(semIn);
            } else if (!this.ehPont(')') && !this.ehPont(']') && !this.ehPont('}') && !this.ehPont(',')
                && !this.ehPont(';') && !this.ehPont(':') && t.tipo !== TipoToken.FIM
                && t.tipo !== TipoToken.TEMPLATE_MEIO && t.tipo !== TipoToken.TEMPLATE_FIM) {
                argument = this.analisarAtribuicao(semIn);
            }
        }
        return this.no('YieldExpression', inicio, { delegate, argument });
    }

    // Condicional -> Binária ('?' Atribuição ':' Atribuição)?
    analisarCondicional(semIn) {
        const inicio = this.atual();
        const test = this.analisarBinaria(1, semIn);
        if (!this.aceitar('?')) return test;
        const consequent = this.analisarAtribuicao();
        this.esperar(':');
        const alternate = this.analisarAtribuicao(semIn);
        return this.no('ConditionalExpression', inicio, { test, consequent, alternate });
    }

    operadorBinario(semIn) {
        const t = this.atual();
        if (t.tipo === TipoToken.PONTUACAO && PRECEDENCIA[t.valor] !== undefined) return t.valor;
        if (this.ehPalavra('instanceof')) return 'instanceof';
        if (this.ehPalavra('in') && !semIn) return 'in';
        return null;
    }

    /**
     * Binária -> Unária (OperadorBinário Unária)*
     * Resolvida por "precedence climbing": só consome operadores com
     * precedência >= precMinima; o lado direito é analisado com uma
     * precedência maior, garantindo a associatividade à esquerda
     * (exceto `**`, que é associativo à direita).
     */
    analisarBinaria(precMinima, semIn) {
        const inicio = this.atual();
        let esquerda = this.analisarUnaria();
        while (true) {
            const op = this.operadorBinario(semIn);
            if (op === null) break;
            const prec = PRECEDENCIA[op];
            if (prec < precMinima) break;
            this.consumir();
            const direita = this.analisarBinaria(op === '**' ? prec : prec + 1, semIn);
            const tipo = OPERADORES_LOGICOS.has(op) ? 'LogicalExpression' : 'BinaryExpression';
            esquerda = this.no(tipo, inicio, { operator: op, left: esquerda, right: direita });
        }
        return esquerda;
    }

    // Unária -> ('!' | '-' | '+' | '~' | 'typeof' | 'void' | 'delete' | 'await') Unária
    //         | ('++' | '--') Unária
    //         | Pósfixa
    analisarUnaria() {
        const t = this.atual();
        const ehOpUnario = (t.tipo === TipoToken.PONTUACAO && OPERADORES_UNARIOS.has(t.valor))
            || this.ehPalavra('typeof') || this.ehPalavra('void') || this.ehPalavra('delete');
        if (ehOpUnario) {
            this.consumir();
            const argument = this.analisarUnaria();
            return this.no('UnaryExpression', t, { operator: t.valor, prefix: true, argument });
        }
        if (this.ehPalavra('await')) {
            if (this.ctx.emFuncao && !this.ctx.emAsync) throw this.erro("'await' só pode ser usado dentro de funções async");
            this.consumir();
            const argument = this.analisarUnaria();
            return this.no('AwaitExpression', t, { argument });
        }
        if (this.ehPont('++') || this.ehPont('--')) {
            this.consumir();
            const argument = this.analisarUnaria();
            this.verificarAlvoIncremento(argument, t);
            return this.no('UpdateExpression', t, { operator: t.valor, prefix: true, argument });
        }
        // Pósfixa -> ChamadaOuMembro ('++' | '--')?
        const expr = this.analisarChamadaOuMembro();
        const op = this.atual();
        if ((this.ehPont('++') || this.ehPont('--')) && !op.quebraAntes) {
            this.verificarAlvoIncremento(expr, op);
            this.consumir();
            return this.no('UpdateExpression', t, { operator: op.valor, prefix: false, argument: expr });
        }
        return expr;
    }

    verificarAlvoIncremento(alvo, token) {
        if (alvo.type !== 'Identifier' && alvo.type !== 'MemberExpression') {
            throw this.erro('alvo inválido para ++ ou --', token);
        }
    }

    /**
     * ChamadaOuMembro -> (New | Primária) Sufixo*
     * Sufixo -> '.' Nome | '?.' Nome | '[' Expressão ']' | '?.[' Expressão ']'
     *         | Argumentos | '?.' Argumentos
     */
    analisarChamadaOuMembro() {
        const inicio = this.atual();
        let expr = this.ehPalavra('new') ? this.analisarNew() : this.analisarPrimaria();
        let emCadeiaOpcional = false; // depois de um ?. todos os acessos são "opcionais"
        const tipoMembro = () => (emCadeiaOpcional ? 'OptionalMemberExpression' : 'MemberExpression');
        const tipoChamada = () => (emCadeiaOpcional ? 'OptionalCallExpression' : 'CallExpression');
        while (true) {
            if (this.aceitar('.')) {
                const property = this.analisarNomeDepoisDoPonto();
                expr = this.no(tipoMembro(), inicio, { object: expr, property, computed: false, ...(emCadeiaOpcional ? { optional: false } : {}) });
            } else if (this.ehPont('?.')) {
                this.consumir();
                emCadeiaOpcional = true;
                if (this.ehPont('(')) {
                    const args = this.analisarArgumentos();
                    expr = this.no('OptionalCallExpression', inicio, { callee: expr, arguments: args, optional: true });
                } else if (this.aceitar('[')) {
                    const property = this.analisarExpressao();
                    this.esperar(']');
                    expr = this.no('OptionalMemberExpression', inicio, { object: expr, property, computed: true, optional: true });
                } else {
                    const property = this.analisarNomeDepoisDoPonto();
                    expr = this.no('OptionalMemberExpression', inicio, { object: expr, property, computed: false, optional: true });
                }
            } else if (this.aceitar('[')) {
                const property = this.analisarExpressao();
                this.esperar(']');
                expr = this.no(tipoMembro(), inicio, { object: expr, property, computed: true, ...(emCadeiaOpcional ? { optional: false } : {}) });
            } else if (this.ehPont('(')) {
                const args = this.analisarArgumentos();
                expr = this.no(tipoChamada(), inicio, { callee: expr, arguments: args, ...(emCadeiaOpcional ? { optional: false } : {}) });
            } else if (this.atual().tipo === TipoToken.TEMPLATE_COMPLETO || this.atual().tipo === TipoToken.TEMPLATE_INICIO) {
                throw this.erro('template strings com tag (tag`...`) não são suportadas');
            } else {
                break;
            }
        }
        return expr;
    }

    analisarNomeDepoisDoPonto() {
        const t = this.atual();
        if (this.ehPont('#')) throw this.erro('campos e métodos privados (#nome) não são suportados');
        if (t.tipo !== TipoToken.IDENTIFICADOR && t.tipo !== TipoToken.PALAVRA_RESERVADA) {
            throw this.erro(`esperado o nome de uma propriedade depois de '.' mas foi encontrado ${this.descrever(t)}`);
        }
        this.consumir();
        return this.no('Identifier', t, { name: t.valor });
    }

    // New -> 'new' (New | Primária) ('.' Nome | '[' Expressão ']')* Argumentos?
    analisarNew() {
        const inicio = this.consumir();
        if (this.ehPont('.')) throw this.erro("'new.target' não é suportado");
        let callee = this.ehPalavra('new') ? this.analisarNew() : this.analisarPrimaria();
        while (true) {
            if (this.aceitar('.')) {
                const property = this.analisarNomeDepoisDoPonto();
                callee = this.no('MemberExpression', inicio, { object: callee, property, computed: false });
            } else if (this.aceitar('[')) {
                const property = this.analisarExpressao();
                this.esperar(']');
                callee = this.no('MemberExpression', inicio, { object: callee, property, computed: true });
            } else {
                break;
            }
        }
        const args = this.ehPont('(') ? this.analisarArgumentos() : [];
        return this.no('NewExpression', inicio, { callee, arguments: args });
    }

    // Argumentos -> '(' (Argumento (',' Argumento)*)? ')'
    // Argumento  -> '...'? Atribuição
    analisarArgumentos() {
        this.esperar('(');
        const args = [];
        while (!this.ehPont(')')) {
            const t = this.atual();
            if (this.aceitar('...')) args.push(this.no('SpreadElement', t, { argument: this.analisarAtribuicao() }));
            else args.push(this.analisarAtribuicao());
            this.esperarSeparador(')');
        }
        this.esperar(')');
        return args;
    }

    // Primária -> Número | String | Template | 'true' | 'false' | 'null' | 'this' | 'super'
    //           | Identificador | '(' Expressão ')' | Array | Objeto | Função | Classe
    analisarPrimaria() {
        const t = this.atual();
        switch (t.tipo) {
            case TipoToken.NUMERO:
                this.consumir();
                return this.no('NumericLiteral', t, { value: t.valor });
            case TipoToken.STRING:
                this.consumir();
                return this.no('StringLiteral', t, { value: t.valor });
            case TipoToken.TEMPLATE_COMPLETO:
            case TipoToken.TEMPLATE_INICIO:
                return this.analisarTemplate();
            case TipoToken.IDENTIFICADOR:
                if (this.ehAsyncFunction()) {
                    this.consumir();
                    return this.analisarFuncao(false, true, t);
                }
                return this.analisarIdentificador();
            case TipoToken.PALAVRA_RESERVADA:
                switch (t.valor) {
                    case 'true': case 'false':
                        this.consumir();
                        return this.no('BooleanLiteral', t, { value: t.valor === 'true' });
                    case 'null':
                        this.consumir();
                        return this.no('NullLiteral', t, {});
                    case 'this':
                        this.consumir();
                        return this.no('ThisExpression', t, {});
                    case 'super':
                        this.consumir();
                        if (!this.ehPont('(') && !this.ehPont('.') && !this.ehPont('[')) throw this.erro("'super' deve ser seguido de '(' ou '.'");
                        return this.no('Super', t, {});
                    case 'function':
                        return this.analisarFuncao(false, false);
                    case 'class':
                        return this.analisarClasse(false);
                    default:
                        break;
                }
                throw this.erro(`'${t.valor}' é uma palavra reservada e não pode ser usada aqui`);
            case TipoToken.PONTUACAO:
                if (t.valor === '(') {
                    this.consumir();
                    const expr = this.analisarExpressao();
                    this.esperar(')');
                    expr.extra = { parenthesized: true };
                    return expr;
                }
                if (t.valor === '[') return this.analisarArray();
                if (t.valor === '{') return this.analisarObjeto();
                if (t.valor === '/' || t.valor === '/=') throw this.erro('expressões regulares (/.../) não são suportadas');
                if (t.valor === '#') throw this.erro('campos e métodos privados (#nome) não são suportados');
                break;
            default:
                break;
        }
        throw this.erro(`expressão esperada mas foi encontrado ${this.descrever(t)}`);
    }

    // Template -> TEMPLATE_COMPLETO | TEMPLATE_INICIO Expressão (TEMPLATE_MEIO Expressão)* TEMPLATE_FIM
    analisarTemplate() {
        const inicio = this.atual();
        const quasis = [];
        const expressions = [];
        const elemento = (tok, tail) => this.no('TemplateElement', tok, { value: { raw: tok.cru, cooked: tok.valor }, tail });
        if (inicio.tipo === TipoToken.TEMPLATE_COMPLETO) {
            this.consumir();
            quasis.push(elemento(inicio, true));
            return this.no('TemplateLiteral', inicio, { quasis, expressions });
        }
        this.consumir();
        quasis.push(elemento(inicio, false));
        while (true) {
            expressions.push(this.analisarExpressao());
            const t = this.atual();
            if (t.tipo === TipoToken.TEMPLATE_MEIO) {
                this.consumir();
                quasis.push(elemento(t, false));
            } else if (t.tipo === TipoToken.TEMPLATE_FIM) {
                this.consumir();
                quasis.push(elemento(t, true));
                break;
            } else {
                throw this.erro(`esperado '}' para fechar o \${ da template string mas foi encontrado ${this.descrever(t)}`);
            }
        }
        return this.no('TemplateLiteral', inicio, { quasis, expressions });
    }

    // Array -> '[' (Elemento (',' Elemento)*)? ']'      Elemento -> '...'? Atribuição | vazio
    analisarArray() {
        const inicio = this.consumir();
        const elements = [];
        while (!this.ehPont(']')) {
            if (this.ehPont(',')) {
                this.consumir();
                elements.push(null);
                continue;
            }
            const t = this.atual();
            if (this.aceitar('...')) elements.push(this.no('SpreadElement', t, { argument: this.analisarAtribuicao() }));
            else elements.push(this.analisarAtribuicao());
            this.esperarSeparador(']');
        }
        this.esperar(']');
        return this.no('ArrayExpression', inicio, { elements });
    }

    // Objeto -> '{' (Propriedade (',' Propriedade)*)? '}'
    // Propriedade -> '...' Atribuição | NomePropriedade ':' Atribuição
    //              | Identificador | Método
    analisarObjeto() {
        const inicio = this.consumir();
        const properties = [];
        while (!this.ehPont('}')) {
            properties.push(this.analisarPropriedade());
            this.esperarSeparador('}');
        }
        this.esperar('}');
        return this.no('ObjectExpression', inicio, { properties });
    }

    analisarPropriedade() {
        const inicio = this.atual();
        if (this.aceitar('...')) return this.no('SpreadElement', inicio, { argument: this.analisarAtribuicao() });

        const proximoEhNome = () => {
            const p = this.espiar();
            return !(p.tipo === TipoToken.PONTUACAO && [',', ':', '(', '}', '='].includes(p.valor));
        };
        let kind = 'method';
        let ehAsync = false;
        if ((this.ehIdent(inicio, 'get') || this.ehIdent(inicio, 'set')) && proximoEhNome()) {
            kind = this.consumir().valor;
        } else if (this.ehAsyncModificador() && proximoEhNome()) {
            this.consumir();
            ehAsync = true;
        }
        const generator = this.aceitar('*');
        const tokenChave = this.atual();
        const { key, computed } = this.analisarNomePropriedade();

        if (this.ehPont('(')) {
            const { params, body } = this.analisarCorpoDeFuncao(generator, ehAsync);
            return this.no('ObjectMethod', inicio, { kind, key, computed, generator, async: ehAsync, params, body });
        }
        if (kind !== 'method' || ehAsync || generator) throw this.erro("esperado '(' para o método");
        if (this.aceitar(':')) {
            const value = this.analisarAtribuicao();
            return this.no('ObjectProperty', inicio, { key, value, computed, shorthand: false });
        }
        // Forma abreviada: { nome } é o mesmo que { nome: nome }
        if (computed || key.type !== 'Identifier' || tokenChave.tipo !== TipoToken.IDENTIFICADOR) {
            throw this.erro(`esperado ':' mas foi encontrado ${this.descrever(this.atual())}`);
        }
        let value = this.no('Identifier', tokenChave, { name: key.name });
        if (this.ehPont('=')) {
            // { a = 1 } só é válido em desestruturação: ({ a = 1 } = obj)
            this.consumir();
            value = this.no('AssignmentPattern', tokenChave, { left: value, right: this.analisarAtribuicao() });
        }
        return this.no('ObjectProperty', inicio, { key, value, computed: false, shorthand: true });
    }
}

/** Atalho: código-fonte -> AST (faz a análise léxica e a sintática). */
function analisarCodigo(codigo) {
    const tokens = analisarLexico(codigo);
    return new Parser(tokens).analisarPrograma();
}

module.exports = { Parser, analisarCodigo };
