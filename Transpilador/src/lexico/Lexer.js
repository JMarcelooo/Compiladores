// =====================================================================
// ANALISADOR LÉXICO
//
// Lê o código-fonte JavaScript caractere por caractere e o divide em
// tokens (números, strings, identificadores, palavras reservadas e
// símbolos). Espaços e comentários são descartados.
//
// Cada token guarda:
//   tipo        - categoria (ver TipoToken)
//   valor       - texto/valor do token (o número já convertido, a string
//                 já com os escapes resolvidos)
//   linha/coluna- posição no arquivo (para mensagens de erro)
//   inicio/fim  - posição em caracteres no código-fonte
//   quebraAntes - true se havia uma quebra de linha antes do token
//                 (usado pela inserção automática de ';')
// =====================================================================

const { TipoToken, PALAVRAS_RESERVADAS, PONTUACOES } = require('./tokens');
const { ErroLexico } = require('../core/errors');

const LETRA = /[\p{L}\p{Nl}$_]/u;
const LETRA_OU_DIGITO = /[\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}$_‌‍]/u;

class Lexer {
    constructor(codigo) {
        this.codigo = codigo;
        this.pos = 0;        // posição atual no código
        this.linha = 1;
        this.coluna = 0;
        this.tokens = [];
        this.quebraAntes = false;
        // Pilha para saber se um '}' fecha um bloco normal ou um ${ } de template
        this.pilhaChaves = [];
    }

    // ------------------------------------------------------------------
    // Funções auxiliares para andar no código
    // ------------------------------------------------------------------

    atual() { return this.codigo[this.pos]; }
    proximo(n = 1) { return this.codigo[this.pos + n]; }
    acabou() { return this.pos >= this.codigo.length; }

    /** Avança um caractere, atualizando linha e coluna. */
    avancar() {
        const c = this.codigo[this.pos++];
        if (c === '\n' || c === ' ' || c === ' ' || (c === '\r' && this.atual() !== '\n')) {
            this.linha++;
            this.coluna = 0;
        } else {
            this.coluna++;
        }
        return c;
    }

    erro(mensagem, linha = this.linha, coluna = this.coluna) {
        return new ErroLexico(mensagem, linha, coluna);
    }

    /** Cria um token começando na posição guardada em `inicio`. */
    criarToken(tipo, valor, inicio, extra = {}) {
        const token = {
            tipo,
            valor,
            inicio: inicio.pos,
            fim: this.pos,
            linha: inicio.linha,
            coluna: inicio.coluna,
            quebraAntes: this.quebraAntes,
            ...extra,
        };
        this.quebraAntes = false;
        this.tokens.push(token);
        return token;
    }

    marcar() {
        return { pos: this.pos, linha: this.linha, coluna: this.coluna };
    }

    // ------------------------------------------------------------------
    // Laço principal
    // ------------------------------------------------------------------

    /** Retorna a lista completa de tokens do código. */
    analisar() {
        // "#!/usr/bin/env node" na primeira linha é ignorado
        if (this.codigo.startsWith('#!')) {
            while (!this.acabou() && this.atual() !== '\n') this.avancar();
        }
        while (true) {
            this.pularEspacosEComentarios();
            if (this.acabou()) break;
            this.lerToken();
        }
        this.criarToken(TipoToken.FIM, null, this.marcar());
        return this.tokens;
    }

    pularEspacosEComentarios() {
        while (!this.acabou()) {
            const c = this.atual();
            if (c === '\n' || c === '\r' || c === ' ' || c === ' ') {
                this.quebraAntes = true;
                this.avancar();
            } else if (c === ' ' || c === '\t' || c === '\v' || c === '\f' || c === ' ' || c === '﻿' || /\s/.test(c)) {
                this.avancar();
            } else if (c === '/' && this.proximo() === '/') {
                // comentário de linha: // ...
                while (!this.acabou() && this.atual() !== '\n' && this.atual() !== '\r') this.avancar();
            } else if (c === '/' && this.proximo() === '*') {
                // comentário de bloco: /* ... */
                const inicio = this.marcar();
                this.avancar();
                this.avancar();
                while (!(this.atual() === '*' && this.proximo() === '/')) {
                    if (this.acabou()) throw this.erro('comentário /* não foi fechado', inicio.linha, inicio.coluna);
                    if (this.atual() === '\n') this.quebraAntes = true;
                    this.avancar();
                }
                this.avancar();
                this.avancar();
            } else {
                break;
            }
        }
    }

    lerToken() {
        const c = this.atual();
        if (this.ehDigito(c) || (c === '.' && this.ehDigito(this.proximo()))) return this.lerNumero();
        if (c === '"' || c === "'") return this.lerString(c);
        if (c === '`') return this.lerTemplate(true);
        if (c === '}' && this.pilhaChaves[this.pilhaChaves.length - 1] === 'template') {
            this.pilhaChaves.pop();
            return this.lerTemplate(false);
        }
        if (LETRA.test(c)) return this.lerPalavra();
        return this.lerPontuacao();
    }

    ehDigito(c) {
        return c !== undefined && c >= '0' && c <= '9';
    }

    // ------------------------------------------------------------------
    // Números
    // ------------------------------------------------------------------

    lerNumero() {
        const inicio = this.marcar();
        let texto = '';
        const c = this.atual();
        const p = (this.proximo() || '').toLowerCase();

        if (c === '0' && (p === 'x' || p === 'o' || p === 'b')) {
            // Hexadecimal (0x), octal (0o) ou binário (0b)
            const base = p === 'x' ? 16 : p === 'o' ? 8 : 2;
            this.avancar();
            this.avancar();
            const valido = base === 16 ? /[0-9a-fA-F_]/ : base === 8 ? /[0-7_]/ : /[01_]/;
            while (!this.acabou() && valido.test(this.atual())) texto += this.avancar();
            texto = texto.replace(/_/g, '');
            if (texto === '') throw this.erro('número inválido', inicio.linha, inicio.coluna);
            this.verificarFimDoNumero(inicio);
            return this.criarToken(TipoToken.NUMERO, parseInt(texto, base), inicio);
        }

        // Parte inteira
        while (this.ehDigito(this.atual()) || this.atual() === '_') texto += this.avancar();
        // Zero à esquerda (010, 08): no JS antigo 010 era octal (= 8). No modo
        // strict, seguido pelo transpilador, isso é um erro.
        if (texto.length > 1 && texto[0] === '0' && this.ehDigito(texto[1])) {
            throw this.erro(`números com zero à esquerda (${texto}) não são permitidos; para octal use 0o${texto.slice(1)}`, inicio.linha, inicio.coluna);
        }
        // Parte fracionária
        if (this.atual() === '.') {
            texto += this.avancar();
            while (this.ehDigito(this.atual()) || this.atual() === '_') texto += this.avancar();
        }
        // Expoente: 1e10, 2.5E-3
        if (this.atual() === 'e' || this.atual() === 'E') {
            texto += this.avancar();
            if (this.atual() === '+' || this.atual() === '-') texto += this.avancar();
            if (!this.ehDigito(this.atual())) throw this.erro('expoente inválido no número', inicio.linha, inicio.coluna);
            while (this.ehDigito(this.atual())) texto += this.avancar();
        }
        this.verificarFimDoNumero(inicio);
        return this.criarToken(TipoToken.NUMERO, Number(texto.replace(/_/g, '')), inicio);
    }

    verificarFimDoNumero(inicio) {
        if (this.atual() === 'n') throw this.erro('números BigInt (123n) não são suportados', inicio.linha, inicio.coluna);
        if (!this.acabou() && (LETRA.test(this.atual()) || this.ehDigito(this.atual()))) {
            throw this.erro(`caractere inesperado '${this.atual()}' depois de um número`);
        }
    }

    // ------------------------------------------------------------------
    // Strings
    // ------------------------------------------------------------------

    lerString(aspas) {
        const inicio = this.marcar();
        this.avancar(); // aspas de abertura
        let valor = '';
        while (true) {
            if (this.acabou() || this.atual() === '\n' || this.atual() === '\r') {
                throw this.erro('string não foi fechada', inicio.linha, inicio.coluna);
            }
            const c = this.avancar();
            if (c === aspas) break;
            if (c === '\\') valor += this.lerEscape(true);
            else valor += c;
        }
        return this.criarToken(TipoToken.STRING, valor, inicio);
    }

    /** Lê o que vem depois de uma barra invertida: \n, \t, ç, ... */
    lerEscape(emString) {
        const c = this.avancar();
        switch (c) {
            case 'n': return '\n';
            case 't': return '\t';
            case 'r': return '\r';
            case 'b': return '\b';
            case 'f': return '\f';
            case 'v': return '\v';
            case '0':
                if (this.ehDigito(this.atual())) throw this.erro('escapes octais (\\0 seguido de dígito) não são permitidos; use \\x ou \\u');
                return '\0';
            case '1': case '2': case '3': case '4': case '5': case '6': case '7': case '8': case '9':
                // No JS antigo "\1" era o caractere de código octal 1; no modo strict é erro.
                throw this.erro(`escape '\\${c}' não é permitido; use \\x ou \\u`);
            case 'x': {
                const hex = this.avancar() + this.avancar();
                if (!/^[0-9a-fA-F]{2}$/.test(hex)) this.erroEscape();
                return String.fromCharCode(parseInt(hex, 16));
            }
            case 'u': {
                let hex = '';
                if (this.atual() === '{') {
                    this.avancar();
                    while (this.atual() !== '}' && !this.acabou()) hex += this.avancar();
                    this.avancar();
                } else {
                    for (let i = 0; i < 4; i++) hex += this.avancar() || '';
                }
                if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) this.erroEscape();
                return String.fromCodePoint(parseInt(hex, 16));
            }
            case '\r':
                if (this.atual() === '\n') this.avancar();
                return '';
            case '\n': case ' ': case ' ':
                return ''; // continuação de linha
            case undefined:
                throw this.erro('string não foi fechada');
            default:
                return c; // \" \' \\ e qualquer outro caractere
        }
    }

    erroEscape() {
        throw this.erro('sequência de escape inválida');
    }

    // ------------------------------------------------------------------
    // Template strings: `texto ${expressao} texto`
    //
    // O template é dividido em pedaços. As expressões entre ${ e } são
    // analisadas normalmente como tokens comuns:
    //   `a${x}b${y}c`  =>  TEMPLATE_INICIO("a") x TEMPLATE_MEIO("b") y TEMPLATE_FIM("c")
    // ------------------------------------------------------------------

    lerTemplate(comeco) {
        const inicio = this.marcar();
        this.avancar(); // ` ou }
        let cozido = '';
        let cru = '';
        while (true) {
            if (this.acabou()) throw this.erro('template string não foi fechada', inicio.linha, inicio.coluna);
            const c = this.atual();
            if (c === '`') {
                this.avancar();
                const tipo = comeco ? TipoToken.TEMPLATE_COMPLETO : TipoToken.TEMPLATE_FIM;
                return this.criarToken(tipo, cozido, inicio, { cru });
            }
            if (c === '$' && this.proximo() === '{') {
                this.avancar();
                this.avancar();
                this.pilhaChaves.push('template');
                const tipo = comeco ? TipoToken.TEMPLATE_INICIO : TipoToken.TEMPLATE_MEIO;
                return this.criarToken(tipo, cozido, inicio, { cru });
            }
            if (c === '\\') {
                const antes = this.pos;
                this.avancar();
                cozido += this.lerEscape(false);
                cru += this.codigo.slice(antes, this.pos);
                continue;
            }
            if (c === '\r') {
                // \r\n dentro de templates vira \n
                this.avancar();
                if (this.atual() === '\n') this.avancar();
                cozido += '\n';
                cru += '\n';
                continue;
            }
            cozido += c;
            cru += c;
            this.avancar();
        }
    }

    // ------------------------------------------------------------------
    // Identificadores e palavras reservadas
    // ------------------------------------------------------------------

    lerPalavra() {
        const inicio = this.marcar();
        let palavra = '';
        while (!this.acabou() && LETRA_OU_DIGITO.test(this.atual())) palavra += this.avancar();
        const tipo = PALAVRAS_RESERVADAS.has(palavra) ? TipoToken.PALAVRA_RESERVADA : TipoToken.IDENTIFICADOR;
        return this.criarToken(tipo, palavra, inicio);
    }

    // ------------------------------------------------------------------
    // Operadores e pontuação
    // ------------------------------------------------------------------

    lerPontuacao() {
        const inicio = this.marcar();
        for (const simbolo of PONTUACOES) {
            if (this.codigo.startsWith(simbolo, this.pos)) {
                // "?." seguido de dígito é o operador ternário: a?.5:1
                if (simbolo === '?.' && this.ehDigito(this.proximo(2))) continue;
                for (let i = 0; i < simbolo.length; i++) this.avancar();
                if (simbolo === '{') this.pilhaChaves.push('chave');
                if (simbolo === '}') this.pilhaChaves.pop();
                return this.criarToken(TipoToken.PONTUACAO, simbolo, inicio);
            }
        }
        throw this.erro(`caractere inesperado '${this.atual()}'`);
    }
}

/** Atalho: código-fonte -> lista de tokens. */
function analisarLexico(codigo) {
    return new Lexer(codigo).analisar();
}

module.exports = { Lexer, analisarLexico };
