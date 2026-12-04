function diaDaSemana(n) {
    let nome;
    switch (n) {
        case 0: nome = "domingo"; break;
        case 1: nome = "segunda"; break;
        case 6: nome = "sábado"; break;
        default: nome = "dia útil";
    }
    return nome;
}
console.log(diaDaSemana(0), diaDaSemana(1), diaDaSemana(3), diaDaSemana(6));

function categoria(c) {
    switch (c) {
        case "a":
        case "e":
        case "i":
        case "o":
        case "u":
            return "vogal";
        case " ":
            return "espaço";
        default:
            return "consoante";
    }
}
console.log("ola mundo".split("").map(categoria).join(","));

// default no meio e fallthrough
for (let x = 0; x < 4; x++) {
    let saida = "";
    switch (x) {
        case 1:
            saida += "um ";
        default:
            saida += "padrão ";
        case 2:
            saida += "dois";
            break;
        case 3:
            saida += "três";
    }
    console.log(x, saida);
}

// break e continue em laços (com rótulo)
for (let i = 0; i < 10; i++) {
    if (i % 2 === 0) continue;
    if (i > 7) break;
    console.log("ímpar", i);
}
externo: for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
        if (j === 1) continue externo;
        if (i === 2) break externo;
        console.log("par", i, j);
    }
}
let n = 0;
while (true) {
    n++;
    switch (n) {
        case 2: continue;
        case 5: break;
    }
    if (n >= 5) break;
    console.log("while", n);
}
let d = 0;
do {
    d++;
    if (d === 2) continue;
    console.log("do", d);
} while (d < 4);
