const produto = { nome: "Caneta", preco: 2.5, tags: ["escritório", "azul"] };
console.log(produto);
console.log(Object.keys(produto), Object.values(produto));
console.log(Object.entries({ a: 1, b: 2 }));
const { nome, preco, estoque = 10 } = produto;
console.log(nome, preco, estoque);
const [primeira, ...outras] = [1, 2, 3, 4];
console.log(primeira, outras);
const copia = { ...produto, preco: 3 };
console.log(copia.preco, produto.preco);
const chave = "dinâmica";
const obj = { [chave]: 1, ["outra" + 2]: 2, 10: "dez", 2: "dois" };
console.log(obj);
delete obj.outra2;
console.log(obj, "outra2" in obj);
let x = 1, y = 2;
[x, y] = [y, x];
console.log(x, y);
const aninhado = { nivel1: { nivel2: { nivel3: { nivel4: "fundo" } } }, lista: [[1, [2, [3, [4]]]]] };
console.log(aninhado);
console.log(JSON.stringify(produto));
console.log(JSON.stringify({ a: [1, { b: 2 }], c: "x", d: undefined, e: null }, null, 2));
const lido = JSON.parse('{"x": 1, "y": [true, null, "s"], "z": {"w": -2.5e2}}');
console.log(lido.y[0], lido.z.w, lido);
const usuario = { perfil: { endereco: null } };
console.log(usuario.perfil?.endereco?.rua, usuario.contato?.email, usuario.perfil.endereco ?? "sem endereço");
console.log(usuario.metodo?.(), typeof usuario.perfil?.toString);
const longo = { identificador: 123456, descricao: "um texto bem comprido aqui", ativo: true, categoria: "teste" };
console.log(longo);
const pessoas = [
    { nome: "Ana", idade: 31 },
    { nome: "Bruno", idade: 25 },
    { nome: "Carla", idade: 40 },
];
console.log(pessoas);
console.log(pessoas.map(({ nome }) => nome), pessoas.filter(p => p.idade > 30).length);
const ordenadas = [...pessoas].sort((a, b) => a.idade - b.idade).map(p => p.nome);
console.log(ordenadas);
for (const chave in { um: 1, dois: 2 }) console.log("chave", chave);
for (const [k, v] of Object.entries({ p: 1, q: 2 })) console.log(k, v);
console.log(Object.assign({}, { a: 1 }, { b: 2 }), {}, { vazio: {} });
const f = function nomeada() {};
console.log(f, () => 1, { metodo() {} }, Math.max);
