// Definição dos tokens reconhecidos pelo analisador léxico.

/** Categorias de token. */
const TipoToken = {
    NUMERO: 'NUMERO',                     // 42, 3.14, 1e10, 0xFF, 0b101, 0o17, 1_000
    STRING: 'STRING',                     // "texto" ou 'texto'
    TEMPLATE_COMPLETO: 'TEMPLATE_COMPLETO', // `texto sem ${}`
    TEMPLATE_INICIO: 'TEMPLATE_INICIO',   // `texto ${
    TEMPLATE_MEIO: 'TEMPLATE_MEIO',       // } texto ${
    TEMPLATE_FIM: 'TEMPLATE_FIM',         // } texto`
    IDENTIFICADOR: 'IDENTIFICADOR',       // nomes: x, nomeCompleto, _valor, $el
    PALAVRA_RESERVADA: 'PALAVRA_RESERVADA', // if, while, function, ...
    PONTUACAO: 'PONTUACAO',               // operadores e símbolos: + - * / ( ) { } ; ...
    FIM: 'FIM',                           // fim do arquivo
};

/** Palavras reservadas (não podem ser usadas como nome de variável). */
const PALAVRAS_RESERVADAS = new Set([
    'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
    'delete', 'do', 'else', 'export', 'extends', 'finally', 'for', 'function', 'if',
    'import', 'in', 'instanceof', 'let', 'new', 'return', 'super', 'switch', 'this',
    'throw', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'await',
    'null', 'true', 'false',
]);

// Palavras com significado especial apenas em alguns contextos, mas que
// continuam podendo ser usadas como nomes: async, of, get, set, static.
// O analisador sintático as reconhece pelo contexto (ex.: `async` só é
// palavra-chave antes de `function`, de um método ou de uma arrow function).

/**
 * Operadores e símbolos de pontuação. A lista está ordenada do mais longo
 * para o mais curto para que o analisador sempre escolha o maior símbolo
 * possível (ex.: "===" e não "==" seguido de "=").
 */
const PONTUACOES = [
    '>>>=',
    '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=',
    '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--',
    '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>',
    '{', '}', '(', ')', '[', ']', ';', ',', '<', '>', '+', '-', '*', '/',
    '%', '&', '|', '^', '!', '~', '?', ':', '=', '.', '#', '@',
];

module.exports = { TipoToken, PALAVRAS_RESERVADAS, PONTUACOES };
