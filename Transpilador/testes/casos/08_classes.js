class Animal {
    constructor(nome, som) {
        this.nome = nome;
        this.som = som;
    }
    falar() {
        return `${this.nome} faz ${this.som}`;
    }
    static criar(nome) {
        return new Animal(nome, "...");
    }
}

class Cachorro extends Animal {
    constructor(nome) {
        super(nome, "au au");
        this.truques = [];
    }
    aprender(truque) {
        this.truques.push(truque);
        return this;
    }
    falar() {
        return super.falar() + " e abana o rabo";
    }
}

const a = new Animal("Gato", "miau");
const c = new Cachorro("Rex");
c.aprender("sentar").aprender("rolar");
console.log(a.falar());
console.log(c.falar());
console.log(c.truques, c instanceof Cachorro, c instanceof Animal, a instanceof Cachorro);
console.log(Animal.criar("Peixe").falar());
console.log(a);
console.log(c);

class Contador {
    valor = 0;
    incrementar() { this.valor++; return this.valor; }
}
const ct = new Contador();
ct.incrementar();
ct.incrementar();
console.log(ct.valor, ct);

class Ponto {
    constructor(x, y) { this.x = x; this.y = y; }
    toString() { return `(${this.x}, ${this.y})`; }
    distancia(outro) {
        const dx = this.x - outro.x;
        const dy = this.y - outro.y;
        return Math.sqrt(dx * dx + dy * dy);
    }
}
const p = new Ponto(0, 0);
const q = new Ponto(3, 4);
console.log("ponto: " + q, p.distancia(q));

// Objeto literal com método e this
const pessoa = {
    nome: "Ana",
    idade: 30,
    apresentar() {
        return "Olá, sou " + this.nome;
    },
    aniversario() { this.idade += 1; },
};
pessoa.aniversario();
console.log(pessoa.apresentar(), pessoa.idade);

// Função construtora (estilo antigo)
function Carro(modelo) {
    this.modelo = modelo;
}
const carro = new Carro("Fusca");
console.log(carro.modelo, typeof Carro);
