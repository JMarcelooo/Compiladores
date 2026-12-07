// O bloco finally executa exatamente uma vez em todos os caminhos de saída
// do try/catch: fim normal, exceção, exceção dentro do catch, return,
// break e continue.

const log = [];

function semErro() {
    try {
        log.push("try");
    } finally {
        log.push("finally");
    }
}

function erroCapturado() {
    try {
        throw new Error("x");
    } catch (e) {
        log.push("catch " + e.message);
    } finally {
        log.push("finally");
    }
}

function erroNoCatch() {
    try {
        throw new Error("primeiro");
    } catch (e) {
        throw new Error("segundo");
    } finally {
        log.push("finally");
    }
}

function erroSemCatch() {
    try {
        throw new TypeError("sem catch");
    } finally {
        log.push("finally");
    }
}

function retornoNoTry() {
    try {
        return "do try";
    } finally {
        log.push("finally");
    }
}

function retornoNoFinally() {
    try {
        throw new Error("descartado");
    } finally {
        return "o finally venceu";
    }
}

function lacos() {
    const passos = [];
    for (let i = 0; i < 4; i++) {
        try {
            if (i === 1) continue;
            if (i === 3) break;
            passos.push(i);
        } finally {
            passos.push("f" + i);
        }
    }
    return passos.join(",");
}

function aninhado() {
    try {
        try {
            throw new Error("interno");
        } finally {
            log.push("finally interno");
        }
    } catch (e) {
        log.push("catch externo " + e.message);
    } finally {
        log.push("finally externo");
    }
}

semErro();
erroCapturado();
try { erroNoCatch(); } catch (e) { log.push("fora: " + e.message); }
try { erroSemCatch(); } catch (e) { log.push("fora: " + e.name); }
log.push(retornoNoTry());
log.push(retornoNoFinally());
log.push(lacos());
aninhado();
console.log(log.join("\n"));
