function fatorial(n) {
    if (n <= 1) return 1;
    return n * fatorial(n - 1);
}
console.log(fatorial(5), fatorial(10));

function fib(n) {
    return n < 2 ? n : fib(n - 1) + fib(n - 2);
}
const sequencia = [];
for (let i = 0; i < 15; i++) sequencia.push(fib(i));
console.log(sequencia.join(", "));

// Recursão mútua (funções usadas antes de serem declaradas)
console.log(ehPar(10), ehImpar(7), ehPar(3));
function ehPar(n) { return n === 0 ? true : ehImpar(n - 1); }
function ehImpar(n) { return n === 0 ? false : ehPar(n - 1); }

// Arrow function recursiva
const potencia = (base, exp) => exp === 0 ? 1 : base * potencia(base, exp - 1);
console.log(potencia(2, 10));

// Função que usa uma variável global declarada depois dela
function mostraLimite() { return "limite = " + LIMITE; }
const LIMITE = 42;
console.log(mostraLimite());

function hanoi(n, origem, destino, aux, passos) {
    if (n === 0) return passos;
    hanoi(n - 1, origem, aux, destino, passos);
    passos.push(origem + "->" + destino);
    hanoi(n - 1, aux, destino, origem, passos);
    return passos;
}
console.log(hanoi(3, "A", "C", "B", []).join(" "));
