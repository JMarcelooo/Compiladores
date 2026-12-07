// Valores padrão (`{ a = 1 }`) em atribuições por desestruturação: o objeto é
// lido como literal e só depois do `=` vira padrão de desestruturação.

let a, b, x, v;
({ a = 1, b } = { b: 2 });
console.log(a, b);

[{ x = 5 }] = [{}];
console.log(x);

for ({ v = 0 } of [{ v: 3 }, {}]) console.log(v);

const aninhado = { externo: { interno: undefined } };
let interno;
({ externo: { interno = "padrão" } } = aninhado);
console.log(interno);
