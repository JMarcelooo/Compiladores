// `async` é palavra-chave apenas antes de function, de um método ou de uma
// arrow function; nos demais lugares é um nome comum.

const async = 1;
let total = async + 1;
console.log(async, total);

function async2(async) {
    return async * 2;
}
console.log(async2(5));

const config = { async: true, modo: "async" };
const { async: assincrono } = config;
console.log(config.async, assincrono);

const identidade = async => async;
console.log(identidade(7));

// Os usos como palavra-chave continuam funcionando
async function buscar(x) {
    return x * 10;
}
const dobro = async (x) => x * 2;
const metade = async x => x / 2;
const objeto = {
    async carregar() {
        return "carregado";
    },
};
class Servico {
    async iniciar() {
        return "iniciado";
    }
}
(async () => {
    console.log(await buscar(1), await dobro(2), await metade(8));
    console.log(await objeto.carregar(), await new Servico().iniciar());
})();
