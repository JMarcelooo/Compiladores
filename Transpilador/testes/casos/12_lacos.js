let soma = 0;
for (let i = 1; i <= 100; i++) soma += i;
console.log("soma 1..100 =", soma);
let n = 27, passos = 0;
while (n !== 1) {
    n = n % 2 === 0 ? n / 2 : 3 * n + 1;
    passos++;
}
console.log("collatz(27):", passos);
let tentativas = 0;
do {
    tentativas++;
} while (tentativas < 3);
console.log("do-while:", tentativas);
for (const valor of [10, 20, 30]) console.log("for-of", valor);
for (const indice in ["a", "b"]) console.log("for-in", indice, typeof indice);
const tabuada = [];
for (let i = 1; i <= 3; i++) {
    const linha = [];
    for (let j = 1; j <= 3; j++) linha.push(i * j);
    tabuada.push(linha.join("\t"));
}
console.log(tabuada.join("\n"));
for (let i = 0, j = 10; i < j; i += 3, j -= 3) console.log(i, j);
let k = 0;
for (;;) {
    if (++k > 3) break;
}
console.log("k =", k);
const primos = [];
for (let c = 2; primos.length < 10; c++) {
    let ehPrimo = true;
    for (let d = 2; d * d <= c; d++) {
        if (c % d === 0) { ehPrimo = false; break; }
    }
    if (ehPrimo) primos.push(c);
}
console.log(primos);
