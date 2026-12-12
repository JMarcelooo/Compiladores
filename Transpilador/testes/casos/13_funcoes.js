function saudacao(nome = "visitante", sinal = "!") {
    return "Olá, " + nome + sinal;
}
console.log(saudacao(), saudacao("Ana"), saudacao("Bia", "?"));
function somaTodos(...numeros) {
    return numeros.reduce((a, b) => a + b, 0);
}
console.log(somaTodos(), somaTodos(1, 2, 3), somaTodos(...[4, 5, 6]));
function contaArgs() {
    return arguments.length;
}
console.log(contaArgs(1, 2, 3));
function aplicar(fn, valor) { return fn(valor); }
console.log(aplicar(x => x * 3, 7), aplicar(Math.sqrt, 81), aplicar(String, 12) + "!");
function semRetorno() {}
console.log(semRetorno(), typeof semRetorno, semRetorno.name);
const obj = { calcular: function (a, b) { return a * b; } };
console.log(obj.calcular(6, 7), obj.calcular.name);
function ponto({ x, y = 0 }, [a, b] = [1, 2]) {
    return x + y + a + b;
}
console.log(ponto({ x: 1 }), ponto({ x: 1, y: 1 }, [10, 20]));
const curry = a => b => c => a + b + c;
console.log(curry(1)(2)(3));
console.log(["1", "2", "3"].map(Number), [0, 1, "", "a"].filter(Boolean));
const fatorial = function f(n) { return n <= 1 ? 1 : n * f(n - 1); };
console.log(fatorial(6));
function maiorDeTres(a, b, c) {
    if (a >= b && a >= c) {
        return a;
    } else if (b >= a && b >= c) {
        return b;
    } else {
        return c;
    }
}
console.log(maiorDeTres(1, 9, 5), maiorDeTres(7, 2, 3), maiorDeTres(1, 2, 3));
