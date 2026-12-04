// Lê dados da entrada padrão com prompt()
const nome = prompt("Nome: ");
const idade = Number(prompt("Idade: "));
const notas = prompt("Notas separadas por espaço: ").split(" ").map(parseFloat);
console.log();
console.log(`Aluno: ${nome}, ${idade} anos`);
const media = notas.reduce((a, b) => a + b, 0) / notas.length;
console.log("Média:", media.toFixed(1));
if (media >= 7) {
    console.log("Aprovado");
} else if (media >= 5) {
    console.log("Recuperação");
} else {
    console.log("Reprovado");
}
console.log("Daqui a 10 anos terá", idade + 10, "anos");
const fim = prompt("Mais alguma coisa? ");
console.log("Resposta:", fim);
