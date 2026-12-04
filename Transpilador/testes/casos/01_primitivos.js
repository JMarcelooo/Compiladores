// Primitivos são copiados; objetos são compartilhados por referência.
let n = 10;
let m = n;
m = 5;
console.log(n, m);

let texto = "abc";
let outro = texto;
outro += "def";
console.log(texto, outro);

let obj = { valor: 1 };
let mesmo = obj;
mesmo.valor = 2;
console.log(obj.valor, mesmo.valor);

let lista = [1, 2, 3];
let x = lista[0];
x = 100;
console.log(lista, x);

let a = { v: 1 };
let b = a;
b = { v: 2 };
console.log(a.v, b.v);

function altera(p) {
    p = 99;
    return p;
}
let original = 1;
console.log(altera(original), original);

function alteraObjeto(o) {
    o.campo = "mudou";
}
const alvo = { campo: "original" };
alteraObjeto(alvo);
console.log(alvo.campo);

let i = 0;
let j = i++;
let k = ++i;
console.log(i, j, k);
