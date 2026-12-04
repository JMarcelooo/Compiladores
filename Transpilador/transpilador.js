// Transpilador JavaScript (ES6) -> Rust
//
// Etapas:
//   1. Análise léxica     (src/lexico/Lexer.js)      código -> tokens
//   2. Análise sintática  (src/sintatico/Parser.js)  tokens -> AST
//   3. Geração de código  (src/core/Transpiler.js)   AST    -> Rust
//
// Uso:
//   node transpilador.js <entrada.js> <saida.rs>   gera o código Rust (e o runtime.rs)
//   node transpilador.js --tokens <entrada.js>     mostra os tokens
//   node transpilador.js --ast <entrada.js>        mostra a árvore sintática

const fs = require('fs');
const path = require('path');
const { analisarLexico } = require('./src/lexico/Lexer');
const { Parser } = require('./src/sintatico/Parser');
const RustTranspiler = require('./src/core/Transpiler');
const RUST_RUNTIME = require('./src/templates/runtime');

function mostrarTokens(tokens) {
    for (const t of tokens) {
        const valor = t.valor === null ? '' : JSON.stringify(t.valor);
        console.log(`${String(t.linha).padStart(4)}:${String(t.coluna + 1).padEnd(4)} ${t.tipo.padEnd(18)} ${valor}`);
    }
}

function mostrarAst(ast) {
    const semPosicao = (chave, valor) => (['start', 'end', 'loc', 'extra'].includes(chave) ? undefined : valor);
    console.log(JSON.stringify(ast, semPosicao, 2));
}

function main() {
    const args = process.argv.slice(2);
    const modo = args[0] === '--tokens' || args[0] === '--ast' ? args.shift() : null;
    if ((modo && args.length < 1) || (!modo && args.length < 2)) {
        console.error('Uso: node transpilador.js <entrada.js> <saida.rs>');
        console.error('     node transpilador.js --tokens <entrada.js>');
        console.error('     node transpilador.js --ast <entrada.js>');
        process.exit(1);
    }

    try {
        const codigo = fs.readFileSync(args[0], 'utf8');

        // 1. Análise léxica
        const tokens = analisarLexico(codigo);
        if (modo === '--tokens') return mostrarTokens(tokens);

        // 2. Análise sintática
        const ast = new Parser(tokens).analisarPrograma();
        if (modo === '--ast') return mostrarAst(ast);

        // 3. Geração de código
        const rust = new RustTranspiler().processAst(ast);

        const saida = args[1];
        fs.mkdirSync(path.dirname(path.resolve(saida)), { recursive: true });
        fs.writeFileSync(saida, rust);
        fs.writeFileSync(path.join(path.dirname(saida), 'runtime.rs'), RUST_RUNTIME);
        console.log(`Sucesso! Compilado para: ${saida}`);
    } catch (err) {
        if (['ErroLexico', 'ErroSintatico', 'TranspileError'].includes(err.name)) {
            console.error(err.name === 'TranspileError' ? `Erro: ${err.message}` : err.message);
        } else {
            console.error('Erro interno do transpilador:', err.stack);
        }
        process.exit(1);
    }
}

main();
