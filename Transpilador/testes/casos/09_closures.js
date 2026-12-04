function criarContador() {
    let contagem = 0;
    return {
        incrementar: () => ++contagem,
        valor: () => contagem,
    };
}
const c1 = criarContador();
const c2 = criarContador();
c1.incrementar(); c1.incrementar(); c2.incrementar();
console.log(c1.valor(), c2.valor());

const funcoes = [];
for (let i = 0; i < 3; i++) {
    funcoes.push(() => i);
}
console.log(funcoes.map(f => f()));

const somadores = [1, 2, 3].map(n => x => x + n);
console.log(somadores[2](10));

function memoizar(fn) {
    const cache = {};
    return (n) => {
        if (n in cache) return cache[n];
        const r = fn(n);
        cache[n] = r;
        return r;
    };
}
let chamadas = 0;
const quadrado = memoizar(n => { chamadas++; return n * n; });
console.log(quadrado(4), quadrado(4), quadrado(5), chamadas);

function escopo() {
    if (true) {
        var dentro = "var vaza do bloco";
        let bloco = "let não vaza";
    }
    return dentro;
}
console.log(escopo());

const x = "global";
function sombra() {
    const x = "local";
    return x;
}
console.log(sombra(), x);

const compor = (...fns) => (v) => fns.reduceRight((acc, f) => f(acc), v);
const dobro = n => n * 2;
const inc = n => n + 1;
console.log(compor(dobro, inc)(5));

(function () {
    console.log("IIFE executada");
})();
