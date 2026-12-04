# JavaScript para Compiladores e Paradigmas de Programação

Este repositório serve como um depósito de **exemplos da linguagem JavaScript**, focando em conceitos e estruturas relevantes para a disciplina de **Compiladores e Paradigmas de Programação**.

Aqui você encontrará códigos que exploram diferentes aspectos da linguagem, desde sintaxes básicas até a aplicação de paradigmas de programação, como o funcional e o orientado a objetos. Os exemplos foram criados para ajudar na compreensão de como o JavaScript se comporta, o que é fundamental para entender o processo de compilação e as diferentes abordagens de desenvolvimento.

## Conteúdo

Cada pasta neste repositório representa um conjunto de exemplos relacionado a um tópico específico da disciplina. Sinta-se à vontade para explorar os arquivos e entender como cada conceito é aplicado na prática.

---

### Como usar

Você pode clonar este repositório para estudar os exemplos localmente. Basta abrir os arquivos em seu editor de código preferido e rodar os scripts em um ambiente Node.js ou no navegador, dependendo do exemplo.

## Transpilador

Um transpilador Source-to-Source de JavaScript (ES6) para Rust, com analisador
léxico e analisador sintático descendente recursivo próprios (sem bibliotecas
externas). A documentação completa (tokens, gramática, geração de código) está em
[`Transpilador/docs/DOCUMENTACAO.md`](Transpilador/docs/DOCUMENTACAO.md).

### 📋 Pré-requisitos

* [Node.js](https://nodejs.org/) (para rodar o transpilador)
* [Rust](https://www.rust-lang.org/tools/install) (para compilar o código gerado)

Não é preciso instalar dependências com `npm install`.

### 🛠️ Como usar

```bash
git clone https://github.com/JMarcelooo/Compiladores
cd Compiladores/Transpilador

# 1. Transpilar (gera saida/imc.rs e saida/runtime.rs)
node transpilador.js exemplos/imc.js saida/imc.rs

# 2. Compilar e executar
rustc saida/imc.rs -o saida/imc
./saida/imc          # Linux/Mac
saida\imc.exe        # Windows
```

Para ver cada etapa separadamente:

```bash
node transpilador.js --tokens exemplos/imc.js   # saída do analisador léxico
node transpilador.js --ast exemplos/imc.js      # árvore sintática
```

### ✅ Testes

```bash
cd Transpilador
npm test
```

Cada programa de `Transpilador/testes/casos/` e dos exemplos do repositório é
transpilado, compilado com `rustc` e executado; a saída é comparada com a do Node.js.

### ✨ Funcionalidades Suportadas

* ✅ Variáveis (`var`, `let`, `const`), tipos primitivos, desestruturação
* ✅ Operações aritméticas, relacionais, lógicas (`&&`, `||`, `!`, `??`) e bit a bit
* ✅ `if`/`else`, `switch`, operador ternário
* ✅ `for`, `while`, `do...while`, `for...of`, `for...in`, `break`/`continue` com rótulos
* ✅ Funções, arrow functions, parâmetros padrão e rest, recursão, closures
* ✅ Arrays, objetos, classes com herança (`extends`/`super`)
* ✅ Exceções (`throw`, `try`/`catch`/`finally`)
* ✅ `console.log`, `prompt` (entrada padrão), `Math`, `JSON`, `Map`, `Set`
* ✅ `setTimeout`, Promises, `async`/`await` e generators (`function*`)
