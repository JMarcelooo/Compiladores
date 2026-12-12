// Suíte de testes do transpilador.
//
// Para cada arquivo em testes/casos/*.js:
//   1. executa o programa com o Node.js e guarda a saída (resultado esperado);
//   2. transpila para Rust, compila com rustc e executa o binário;
//   3. compara as duas saídas (e o código de saída).
// Se existir um arquivo .entrada com o mesmo nome, ele é usado como entrada padrão.
//
// Para cada arquivo em testes/erros/*.js, verifica que o transpilador recusa o
// programa com a mensagem indicada no comentário "// ERRO: ..." da 1ª linha.
//
// Uso: node testes/executar_testes.js [filtro]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RAIZ = path.join(__dirname, '..');
const TRANSPILADOR = path.join(RAIZ, 'transpilador.js');
const PASTA_CASOS = path.join(__dirname, 'casos');
const PASTA_ERROS = path.join(__dirname, 'erros');
const PASTA_EXEMPLOS = [path.join(RAIZ, 'exemplos'), path.join(RAIZ, '..', 'exemplos')];
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'transpilador-testes-'));
const filtro = process.argv[2] || '';

function executar(cmd, args, entrada, extraEnv = {}) {
    const r = spawnSync(cmd, args, {
        input: entrada,
        encoding: 'utf8',
        timeout: 60000,
        env: { ...process.env, TRANSPILADOR_SEM_PAUSA: '1', ...extraEnv },
    });
    return { saida: r.stdout || '', erro: (r.stderr || '') + (r.error ? String(r.error) : ''), codigo: r.status };
}

function listarJs(pasta) {
    if (!fs.existsSync(pasta)) return [];
    const out = [];
    for (const item of fs.readdirSync(pasta).sort()) {
        const p = path.join(pasta, item);
        if (fs.statSync(p).isDirectory()) out.push(...listarJs(p));
        else if (item.endsWith('.js')) out.push(p);
    }
    return out;
}

function mostrarDiferenca(esperado, obtido) {
    const a = esperado.split('\n');
    const b = obtido.split('\n');
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i] !== b[i]) {
            console.log(`      linha ${i + 1}:`);
            console.log(`        node: ${JSON.stringify(a[i])}`);
            console.log(`        rust: ${JSON.stringify(b[i])}`);
            return;
        }
    }
}

function testarCaso(arquivo) {
    const nome = path.basename(arquivo, '.js');
    const arquivoEntrada = arquivo.replace(/\.js$/, '.entrada');
    const entrada = fs.existsSync(arquivoEntrada) ? fs.readFileSync(arquivoEntrada, 'utf8') : '';

    const esperado = executar('node', ['--require', path.join(__dirname, 'prompt_node.js'), arquivo], entrada);

    const pasta = path.join(TEMP, nome);
    fs.mkdirSync(pasta, { recursive: true });
    const rs = path.join(pasta, 'main.rs');
    const bin = path.join(pasta, process.platform === 'win32' ? 'main.exe' : 'main');

    const t = executar('node', [TRANSPILADOR, arquivo, rs]);
    if (t.codigo !== 0) return { ok: false, motivo: `falhou ao transpilar:\n${t.erro}` };

    const c = executar('rustc', ['-o', bin, rs]);
    if (c.codigo !== 0) return { ok: false, motivo: `falhou ao compilar com rustc:\n${c.erro.split('\n').slice(0, 30).join('\n')}` };

    const obtido = executar(bin, [], entrada);
    if (obtido.saida !== esperado.saida) {
        return { ok: false, motivo: 'saída diferente do Node', esperado: esperado.saida, obtido: obtido.saida, erro: obtido.erro };
    }
    const codEsperado = esperado.codigo === 0 ? 0 : 1;
    const codObtido = obtido.codigo === 0 ? 0 : 1;
    if (codEsperado !== codObtido) {
        return { ok: false, motivo: `código de saída diferente (node ${esperado.codigo}, rust ${obtido.codigo})\n${obtido.erro}` };
    }
    return { ok: true };
}

function testarErro(arquivo) {
    const primeira = fs.readFileSync(arquivo, 'utf8').split('\n')[0];
    const m = primeira.match(/\/\/\s*ERRO:\s*(.*)$/);
    const esperado = m ? m[1].trim() : '';
    const t = executar('node', [TRANSPILADOR, arquivo, path.join(TEMP, 'erro.rs')]);
    if (t.codigo === 0) return { ok: false, motivo: 'o transpilador deveria ter recusado o programa' };
    if (!t.erro.includes(esperado)) return { ok: false, motivo: `mensagem esperada: "${esperado}"\n      obtida: ${t.erro.trim()}` };
    return { ok: true };
}

let passou = 0;
let falhou = 0;
function rodar(titulo, arquivos, fn) {
    if (arquivos.length === 0) return;
    console.log(`\n${titulo}`);
    for (const arquivo of arquivos) {
        if (filtro && !arquivo.includes(filtro)) continue;
        const rel = path.relative(path.join(RAIZ, '..'), arquivo);
        const r = fn(arquivo);
        if (r.ok) {
            passou++;
            console.log(`  ok    ${rel}`);
        } else {
            falhou++;
            console.log(`  FALHOU ${rel}: ${r.motivo}`);
            if (r.esperado !== undefined) mostrarDiferenca(r.esperado, r.obtido);
            if (r.erro) console.log(`      stderr: ${r.erro.trim().split('\n').slice(0, 5).join('\n      ')}`);
        }
    }
}

rodar('Casos de teste (saída comparada com o Node.js):', listarJs(PASTA_CASOS), testarCaso);
rodar('Exemplos do repositório:', PASTA_EXEMPLOS.flatMap(listarJs), testarCaso);
rodar('Programas que devem ser recusados:', listarJs(PASTA_ERROS), testarErro);

console.log(`\n${passou} passaram, ${falhou} falharam`);
fs.rmSync(TEMP, { recursive: true, force: true });
process.exit(falhou > 0 ? 1 : 0);
