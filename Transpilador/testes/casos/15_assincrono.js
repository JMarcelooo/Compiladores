console.log("início");
setTimeout(() => console.log("timeout 60"), 60);
setTimeout(() => console.log("timeout 0"), 0);
Promise.resolve("promessa").then(v => console.log("then:", v));
queueMicrotask(() => console.log("microtask"));

function esperar(ms, valor) {
    return new Promise(resolve => setTimeout(() => resolve(valor), ms));
}

async function principal() {
    console.log("principal começou");
    const a = await esperar(10, "A");
    console.log("recebeu", a);
    const [b, c] = await Promise.all([esperar(5, "B"), esperar(1, "C")]);
    console.log("todos:", b, c);
    try {
        await Promise.reject(new Error("falhou"));
    } catch (e) {
        console.log("erro assíncrono:", e.message);
    }
    return "resultado final";
}
principal().then(r => console.log(r));

function* contador(limite) {
    for (let i = 1; i <= limite; i++) {
        const recebido = yield i;
        if (recebido) console.log("gerador recebeu", recebido);
    }
    return "acabou";
}
const g = contador(3);
console.log(g.next(), g.next("olá"), g.next(), g.next(), g.next());
console.log([...contador(4)]);

function* naturais() {
    let n = 0;
    while (true) yield n++;
}
const primeiros = [];
for (const n of naturais()) {
    if (n >= 5) break;
    primeiros.push(n);
}
console.log(primeiros);

new Promise((resolve, reject) => reject("motivo"))
    .then(() => console.log("não"))
    .catch(m => { console.log("catch:", m); return "recuperado"; })
    .then(v => console.log("depois:", v))
    .finally(() => console.log("finally da promise"));
setTimeout(() => {
    let ticks = 0;
    const intervalo = setInterval(() => {
        ticks++;
        console.log("tick", ticks);
        if (ticks === 3) clearInterval(intervalo);
    }, 10);
}, 100);
console.log("fim do script");
