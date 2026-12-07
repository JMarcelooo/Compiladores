// Operandos são avaliados da esquerda para a direita: uma variável à esquerda
// é lida antes de o lado direito (chamada, atribuição, ++) alterá-la.

let i = 1;
console.log(i + i++, i);
console.log(i, i++, i);

let total = 0;
function inc() {
    total += 10;
    return 1;
}
console.log(total + inc(), total);

total = 0;
total += inc();
console.log(total);

let a = 1;
console.log(a, (a = 5), a);

let c = 0;
const lista = [c, c++, c];
const objeto = { antes: c, depois: ++c };
console.log(lista, objeto);

function soma3(x, y, z) {
    return `${x},${y},${z}`;
}
let n = 1;
console.log(soma3(n, n++, n));

const v = [10, 20, 30];
let k = 0;
console.log(v[k] + v[++k], k);

let obj = { valor: 1 };
const outro = { valor: 2 };
obj.valor = (obj = outro, 99);
console.log(obj.valor, outro.valor);
