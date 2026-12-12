// Recursão profunda demais lança RangeError (que pode ser capturado), em vez
// de derrubar o programa com um estouro da pilha.

function conta(n) {
    return n === 0 ? 0 : 1 + conta(n - 1);
}
console.log(conta(5000));

try {
    conta(1e6);
    console.log("não deveria chegar aqui");
} catch (e) {
    console.log(e instanceof RangeError, e.name, e.message);
}

// Depois do erro a pilha volta ao normal e novas chamadas funcionam
console.log(conta(100));

const semFim = () => semFim();
try {
    semFim();
} catch (e) {
    console.log("arrow:", e.name);
}

class No {
    constructor(n) {
        this.filho = n > 0 ? new No(n - 1) : null;
    }
}
try {
    new No(1e6);
} catch (e) {
    console.log("construtor:", e.name);
}

function* contagem(n) {
    if (n > 0) yield* contagem(n - 1);
    yield n;
}
let soma = 0;
for (const v of contagem(300)) soma += v;
console.log(soma);
