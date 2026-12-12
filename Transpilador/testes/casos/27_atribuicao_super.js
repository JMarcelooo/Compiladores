// Atribuições a `super.propriedade`: gravam em `this`; as formas compostas
// leem o valor atual no protótipo da classe pai.

class Base {
    descricao() {
        return "base";
    }
}
Base.prototype.nivel = 1;

class Derivada extends Base {
    configurar() {
        super.nome = "derivada";
        super.nivel += 10;
        super.contador = 0;
        // ++ lê `contador` no protótipo pai (onde ele não existe): o resultado
        // é NaN, como no Node, mesmo depois de `super.contador = 0`.
        super.contador++;
        ++super.contador;
        super.titulo ??= "sem título";
        return this;
    }
    resumo() {
        return `${this.nome} ${this.nivel} ${this.contador} ${this.titulo} ${super.descricao()}`;
    }
}

const d = new Derivada().configurar();
console.log(d.resumo());
console.log(Base.prototype.nivel, Object.keys(d));
