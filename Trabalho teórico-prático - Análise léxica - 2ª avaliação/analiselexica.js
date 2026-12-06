// Ponto extra: reconhecimento de listas de autores em referências bibliográficas.
// Linguagem: JavaScript (Node.js), com o objeto RegExp do próprio JavaScript.
// Execução: node referencias_autores.js

// Definições regulares (as mesmas da Questão 1)
const letra     = '[A-ZÀ-ÖØ-Þ]';
const palavra   = `${letra}${letra}+`;
const sobrenome = `${palavra}(?: ${palavra})*`;
const inicial   = `${letra}\\.`;
const infixo    = '(?:de|da|e)\\.';
const iniciais  = `${inicial}(?: (?:${inicial}|${infixo}))*`;
const autor     = `${sobrenome}, ${iniciais}`;
const autorEtAl = `${sobrenome},? ${iniciais} et al\\.`;
const lista     = `${autor}(?: ${autor})*|${autorEtAl}`;

// Expressão regular final, ancorada para casar a cadeia inteira
const ER = new RegExp(`^(?:${lista})$`);
const reconhece = (s) => ER.test(s);

const corretos = [
  ['SILVA, J. A. LIMA, M.',         'dois autores, o primeiro com duas iniciais'],
  ['ALVES FILHO, S. SOUZA NETO, M.', 'sobrenomes com sufixo (FILHO, NETO)'],
  ['SOUZA, J. da. S. e.',           'infixos "da." e "e." entre as iniciais'],
  ['ALVES FILHO S. et al.',         'um autor seguido de "et al."'],
];

const incorretos = [
  ['silva, J. A.',                  'sobrenome em minúsculas'],
  ['S, J.',                         'sobrenome com apenas uma letra'],
  ['SOUZA, J da. S.',               'inicial "J" sem ponto'],
  ['SILVA, J. LIMA, M. et al.',     '"et al." com mais de um autor'],
];

let acertos = 0;
const rodar = (titulo, esperado, casos) => {
  console.log(`\n${titulo}`);
  for (const [s, motivo] of casos) {
    const obtido = reconhece(s);
    const confere = obtido === esperado;
    if (confere) acertos++;
    console.log(`  ${obtido ? 'ACEITA   ' : 'REJEITADA'}  ${confere ? 'ok' : 'ERRO'}  ${s}   (${motivo})`);
  }
};

rodar('Exemplos corretos (esperado: ACEITA)', true, corretos);
rodar('Exemplos incorretos (esperado: REJEITADA)', false, incorretos);

const total = corretos.length + incorretos.length;
console.log(acertos === total
  ? `\nTodos os ${total} resultados conferem com o esperado.`
  : `\n${total - acertos} resultado(s) diferem do esperado.`);
process.exitCode = acertos === total ? 0 : 1;
