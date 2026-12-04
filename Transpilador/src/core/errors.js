/** Erro encontrado pelo analisador léxico (caractere inválido, string sem fim...). */
class ErroLexico extends Error {
    constructor(mensagem, linha, coluna) {
        super(`Erro léxico (linha ${linha}, coluna ${coluna + 1}): ${mensagem}`);
        this.name = 'ErroLexico';
        this.linha = linha;
        this.coluna = coluna;
    }
}

/** Erro encontrado pelo analisador sintático (comando mal formado). */
class ErroSintatico extends Error {
    constructor(mensagem, linha, coluna) {
        super(`Erro sintático (linha ${linha}, coluna ${coluna + 1}): ${mensagem}`);
        this.name = 'ErroSintatico';
        this.linha = linha;
        this.coluna = coluna;
    }
}

/** Erro de transpilação com a posição no código JavaScript de origem. */
class TranspileError extends Error {
    constructor(message, node) {
        const loc = node && node.loc ? ` (linha ${node.loc.start.line}, coluna ${node.loc.start.column + 1})` : '';
        super(`${message}${loc}`);
        this.name = 'TranspileError';
        this.node = node;
    }
}

module.exports = { ErroLexico, ErroSintatico, TranspileError };
