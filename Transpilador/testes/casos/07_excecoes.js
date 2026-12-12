function dividir(a, b) {
    if (b === 0) throw new Error("divisão por zero");
    return a / b;
}
try {
    console.log(dividir(10, 2));
    console.log(dividir(1, 0));
    console.log("não chega aqui");
} catch (e) {
    console.log("capturou:", e.message, e instanceof Error, e.name);
}

try {
    throw "uma string";
} catch (valor) {
    console.log("valor lançado:", valor);
}

function comFinally() {
    try {
        return "do try";
    } finally {
        console.log("finally executou");
    }
}
console.log(comFinally());

function retornoNoCatch(x) {
    try {
        if (x) throw new TypeError("tipo errado");
        return "ok";
    } catch (e) {
        return "erro: " + e.message + " (" + e.name + ")";
    }
}
console.log(retornoNoCatch(false), retornoNoCatch(true));

class ErroDeValidacao extends Error {
    constructor(campo) {
        super("campo inválido: " + campo);
        this.name = "ErroDeValidacao";
        this.campo = campo;
    }
}
try {
    throw new ErroDeValidacao("email");
} catch (e) {
    console.log(e.name, e.message, e.campo, e instanceof ErroDeValidacao, e instanceof Error);
    console.log(`${e}`);
}

for (let i = 0; i < 5; i++) {
    try {
        if (i === 1) continue;
        if (i === 3) break;
        console.log("laço", i);
    } finally {
        console.log("finally", i);
    }
}

try {
    try {
        throw new Error("interno");
    } catch (e) {
        throw new Error("relançado: " + e.message);
    } finally {
        console.log("finally interno");
    }
} catch (e) {
    console.log(e.message);
}

try {
    const nada = undefined;
    nada.propriedade;
} catch (e) {
    console.log(e instanceof TypeError, e.message);
}
try {
    const naoFuncao = 5;
    naoFuncao();
} catch (e) {
    console.log(e.name);
}
try {
    JSON.parse("{ruim");
} catch (e) {
    console.log(e.name);
}
console.log("fim");
