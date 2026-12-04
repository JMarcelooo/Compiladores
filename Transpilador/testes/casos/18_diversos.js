// Mistura de recursos para testar combinações
class Fila {
    constructor() { this.itens = []; }
    entrar(x) { this.itens.push(x); return this; }
    sair() { return this.itens.shift(); }
    get_tamanho() { return this.itens.length; }
    processar(fn) {
        const resultados = [];
        this.itens.forEach(item => resultados.push(fn.call(this, item)));
        return resultados;
    }
}
const fila = new Fila().entrar(1).entrar(2).entrar(3);
const fator = 10;
console.log(fila.processar(function (x) { return x * fator + this.itens.length; }));
console.log(fila.sair(), fila.get_tamanho());

function buscar(lista, alvo) {
    for (let i = 0; i < lista.length; i++) {
        try {
            if (lista[i] === alvo) return i;
        } finally {
            if (lista[i] === alvo) console.log("achou na posição", i);
        }
    }
    return -1;
}
console.log(buscar(["a", "b", "c"], "b"), buscar([], "x"));

bloco: {
    console.log("antes");
    if (fator > 5) break bloco;
    console.log("nunca");
}

const temporizador = {
    nome: "T1",
    iniciar() {
        return [1, 2].map(n => `${this.nome}-${n}`);
    },
};
console.log(temporizador.iniciar());

var acoes = [];
for (var v = 0; v < 3; v++) acoes.push(() => v);
console.log(acoes.map(f => f()));

function classificar(nota) {
    if (nota >= 9) return "A";
    else if (nota >= 7) return "B";
    return "C";
}
const notas = { joao: 9.5, maria: 7.2, ana: 5 };
for (const [aluno, nota] of Object.entries(notas)) {
    console.log(aluno.padEnd(6, "."), nota.toFixed(1), classificar(nota));
}
let contador = 0;
const incrementar = () => contador++;
incrementar(); incrementar();
console.log("contador:", contador);
const texto = "O rato roeu a roupa";
const contagem = {};
for (const c of texto.toLowerCase()) {
    if (c === " ") continue;
    contagem[c] = (contagem[c] || 0) + 1;
}
console.log(contagem);
console.log([3, 1, 2].sort().map(String).join("") === "123" ? "ordenado" : "não");
console.log([1, 2, 3].includes(2) && !"abc".includes("z"));
