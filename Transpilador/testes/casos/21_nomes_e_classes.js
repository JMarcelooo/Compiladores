// Variável chamada `_this` (padrão comum `const _this = this`) usada dentro
// de arrow functions, e classes que usam o próprio nome no construtor.

const contador = {
    nome: "contador",
    nomes: function () {
        const _this = this;
        return [1, 2].map((i) => `${_this.nome}${i}`);
    },
};
console.log(contador.nomes());

class Pessoa {
    static total = 0;
    constructor(nome) {
        this.nome = nome;
        Pessoa.total++;
        this.id = Pessoa.total;
    }
}
new Pessoa("Ana");
const bruno = new Pessoa("Bruno");
console.log(Pessoa.total, bruno.id);

class Unico {
    constructor() {
        if (Unico.instancia) return Unico.instancia;
        Unico.instancia = this;
    }
}
console.log(new Unico() === new Unico());

class Base {
    padrao = Base.criados = (Base.criados || 0) + 1;
}
new Base();
new Base();
console.log(Base.criados);

const Anonima = class {
    constructor() {
        this.tipo = typeof Anonima;
    }
};
console.log(new Anonima().tipo);
