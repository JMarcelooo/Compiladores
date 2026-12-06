// Ponto extra: analisador sintático descendente recursivo (preditivo), baseado na tabela LL(1).
// Linguagem: JavaScript (Node.js).
// Uso: node analisador_recursivo.js            (roda as duas cadeias do exemplo)
//      node analisador_recursivo.js "a[c]"     (analisa a cadeia informada)

// Gramática sem recursão à esquerda e fatorada (λ = produção vazia)
const PRODUCOES = {
  1:  "S  → a [ A ] S'",
  2:  "S' → [ A ] S'",
  3:  "S' → λ",
  4:  'A  → B',
  5:  'A  → S',
  6:  "B  → C B'",
  7:  "B' → : C",
  8:  "B' → λ",
  9:  'C  → c',
  10: 'C  → λ',
};

// Tabela LL(1): TABELA[não terminal][símbolo da entrada] = número da produção
const TABELA = {
  'S':  { 'a': 1 },
  "S'": { '[': 2, ']': 3, '$': 3 },
  'A':  { 'a': 5, 'c': 4, ':': 4, ']': 4 },
  'B':  { 'c': 6, ':': 6, ']': 6 },
  "B'": { ':': 7, ']': 8 },
  'C':  { 'c': 9, ':': 10, ']': 10 },
};

class ErroSintatico extends Error {
  constructor(posicao, simbolo, mensagem) {
    super(mensagem);
    this.posicao = posicao;
    this.simbolo = simbolo;
  }
}

class Analisador {
  constructor(entrada) {
    this.tokens = [...entrada.replace(/\s+/g, ''), '$'];
    this.i = 0;        // posição do símbolo de lookahead
    this.nivel = 0;    // profundidade da recursão (só para o rastro)
    this.rastro = [];
  }

  get atual() { return this.tokens[this.i]; }

  erro(mensagem) {
    throw new ErroSintatico(this.i + 1, this.atual, mensagem);
  }

  // consome o terminal esperado
  casa(t) {
    if (this.atual !== t) this.erro(`esperado '${t}'`);
    this.i++;
  }

  // consulta a tabela: devolve a produção para (não terminal, lookahead)
  escolhe(nt) {
    const p = TABELA[nt][this.atual];
    if (p === undefined) this.erro(`M[${nt}, ${this.atual}] vazia`);
    this.rastro.push('  '.repeat(this.nivel) + PRODUCOES[p]);
    return p;
  }

  // cada função corresponde a um não terminal; o corpo segue a produção escolhida
  entra(f) { this.nivel++; try { f(); } finally { this.nivel--; } }

  S() {                                   // S → a [ A ] S'
    this.escolhe('S');
    this.entra(() => { this.casa('a'); this.casa('['); this.A(); this.casa(']'); this.Sl(); });
  }

  Sl() {                                  // S' → [ A ] S' | λ
    if (this.escolhe("S'") === 2) {
      this.entra(() => { this.casa('['); this.A(); this.casa(']'); this.Sl(); });
    }
  }

  A() {                                   // A → B | S
    if (this.escolhe('A') === 4) this.entra(() => this.B());
    else this.entra(() => this.S());
  }

  B() {                                   // B → C B'
    this.escolhe('B');
    this.entra(() => { this.C(); this.Bl(); });
  }

  Bl() {                                  // B' → : C | λ
    if (this.escolhe("B'") === 7) this.entra(() => { this.casa(':'); this.C(); });
  }

  C() {                                   // C → c | λ
    if (this.escolhe('C') === 9) this.entra(() => this.casa('c'));
  }

  analisa() {
    this.S();
    this.casa('$');                       // a entrada deve terminar aqui
  }
}

function analisar(entrada) {
  const a = new Analisador(entrada);
  try {
    a.analisa();
    return { aceita: true, rastro: a.rastro };
  } catch (e) {
    if (!(e instanceof ErroSintatico)) throw e;
    const onde = e.simbolo === '$' ? 'fim da entrada' : `'${e.simbolo}'`;
    return { aceita: false, rastro: a.rastro, posicao: e.posicao, mensagem: `${e.posicao}º caractere (${onde}): ${e.message}` };
  }
}

function executar(entrada) {
  const r = analisar(entrada);
  console.log(`\nEntrada: ${entrada}`);
  r.rastro.forEach((l) => console.log('  ' + l));
  console.log(r.aceita ? 'ACEITA' : `ERRO no ${r.mensagem}`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  (args.length ? args : ['a[a[c:c]]', 'a[a[cc:c]]']).forEach(executar);
}

module.exports = { analisar };
