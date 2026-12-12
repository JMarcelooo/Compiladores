// A propriedade `constructor` aponta para a classe/função que criou o valor.

try {
    null.campo;
} catch (e) {
    console.log(e.constructor === TypeError, e.constructor.name);
}

const erro = new RangeError("fora do intervalo");
console.log(erro.constructor === RangeError, erro.constructor.name);

class Animal {}
class Gato extends Animal {}
const g = new Gato();
console.log(g.constructor === Gato, g.constructor.name, new Animal().constructor.name);

console.log(({}).constructor === Object, [].constructor === Array);
console.log("x".constructor === String, (1).constructor === Number, true.constructor === Boolean);

function nomeDoTipo(valor) {
    return valor.constructor.name;
}
console.log(nomeDoTipo([1, 2]), nomeDoTipo({ a: 1 }), nomeDoTipo(g), nomeDoTipo(new Error("x")));
