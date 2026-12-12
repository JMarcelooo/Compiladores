// A variável criada por desestruturação é uma cópia: alterá-la não pode
// alterar o objeto/array de origem (e vice-versa).

const obj = { x: 1, y: { z: 2 } };
let { x, y } = obj;
x = 5;
console.log(obj.x, x);
y.z = 3; // objetos continuam sendo referências
console.log(obj.y.z);

const arr = [1, 2, 3];
let [a, b, ...resto] = arr;
a++;
b += 10;
console.log(arr, a, b, resto);

let { k = 7 } = {};
k++;
console.log(k);

let p, q;
[p, q] = arr;
p = 100;
console.log(arr[0], p);

function incrementa({ n }, [m]) {
    n++;
    m++;
    return n + m;
}
const o = { n: 1 };
const lista = [10];
console.log(incrementa(o, lista), o.n, lista[0]);

function padrao(a, b = a) {
    b++;
    return [a, b];
}
console.log(padrao(1));

for (let [i, j] of [[1, 2]]) {
    i++;
    console.log(i, j);
}
