# Transpilador JavaScript → Rust

## 1. Visão geral

| | |
|---|---|
| **Linguagem de origem** | JavaScript (subconjunto do ECMAScript 2015 / ES6 e posteriores) |
| **Linguagem de destino** | Rust (compilável com `rustc`, sem dependências externas) |
| **Implementação** | Node.js, sem bibliotecas externas |
| **Abordagem** | Analisador léxico escrito à mão + analisador sintático **descendente recursivo** |

### Justificativa

JavaScript é a linguagem mais usada para aplicações web, mas é interpretada e
dinamicamente tipada. Rust gera executáveis nativos rápidos, com segurança de
memória garantida pelo compilador e sem coletor de lixo. Converter programas
JavaScript para Rust permite:

* distribuir um programa JS como um executável nativo, sem precisar do Node.js instalado;
* reaproveitar lógica escrita em JS em projetos Rust (ferramentas de linha de comando, sistemas embarcados, WebAssembly);
* estudar, na prática, como conceitos de uma linguagem dinâmica (tipagem dinâmica, closures, exceções, objetos por referência) podem ser representados em uma linguagem estática e sem coletor de lixo.

## 2. Arquitetura

```
código .js ──► Analisador léxico ──► tokens ──► Analisador sintático ──► AST ──► Gerador de código ──► código .rs + runtime.rs
               src/lexico/Lexer.js              src/sintatico/Parser.js           src/core/Transpiler.js
                                                                                  src/visitors/*.js
```

| Arquivo | Função |
|---|---|
| `transpilador.js` | Programa principal (linha de comando) |
| `src/lexico/tokens.js` | Tipos de token, palavras reservadas e símbolos |
| `src/lexico/Lexer.js` | Analisador léxico |
| `src/sintatico/Parser.js` | Analisador sintático descendente recursivo |
| `src/core/Transpiler.js` | Gerador de código: escopos, funções, closures, controle de fluxo |
| `src/core/Context.js` | Pilha de escopos e de funções usada pelo gerador |
| `src/core/analysis.js` | Análises sobre a AST (variáveis usadas por closures, hoisting) |
| `src/visitors/*.js` | Geração de código para cada tipo de nó da AST (padrão Visitor) |
| `src/templates/runtime.rs` | Biblioteca Rust usada pelo código gerado |
| `testes/` | Testes automáticos |

Cada etapa pode ser vista separadamente:

```bash
node transpilador.js --tokens exemplos/imc.js   # lista de tokens
node transpilador.js --ast exemplos/imc.js      # árvore sintática (JSON)
node transpilador.js exemplos/imc.js imc.rs     # código Rust
```

## 3. Análise léxica

O analisador léxico (`Lexer.js`) percorre o código caractere por caractere e
produz uma lista de tokens. Espaços, quebras de linha e comentários são
descartados, mas o analisador anota em cada token se havia uma quebra de
linha antes dele (`quebraAntes`), informação usada pela inserção automática de
ponto e vírgula.

Cada token tem: `tipo`, `valor`, `linha`, `coluna`, `inicio`, `fim` e `quebraAntes`.

### 3.1 Tipos de token

| Tipo | Descrição | Expressão regular (aproximada) | Exemplos |
|---|---|---|---|
| `NUMERO` | Número decimal, com fração ou expoente | `[0-9][0-9_]*(\.[0-9_]*)?([eE][+-]?[0-9]+)?` ou `\.[0-9]+…` | `42` `3.14` `.5` `1e10` `2.5E-3` `1_000` |
| | Hexadecimal, octal e binário | `0[xX][0-9a-fA-F_]+` `0[oO][0-7_]+` `0[bB][01_]+` | `0xFF` `0o17` `0b1010` |
| `STRING` | Texto entre aspas simples ou duplas, com escapes | `"([^"\\\n]|\\.)*"` ou `'([^'\\\n]|\\.)*'` | `"Olá"` `'texto'` `"linha\n"` |
| `TEMPLATE_COMPLETO` | Template string sem `${}` | `` `[^`]*` `` | `` `texto` `` |
| `TEMPLATE_INICIO` | Começo de template até o primeiro `${` | `` `…${ `` | `` `Olá, ${ `` |
| `TEMPLATE_MEIO` | Trecho entre `}` e o próximo `${` | `}…${` | `} e ${` |
| `TEMPLATE_FIM` | Trecho entre `}` e a crase final | `` }…` `` | `` }!` `` |
| `IDENTIFICADOR` | Nome de variável, função, propriedade | `[\p{L}$_][\p{L}\p{N}$_]*` | `x` `nomeCompleto` `_id` `$el` `média` |
| `PALAVRA_RESERVADA` | Palavra com significado especial (tabela 3.3) | | `if` `function` `true` |
| `PONTUACAO` | Operadores e símbolos (tabela 3.4) | | `+` `===` `=>` `{` |
| `FIM` | Fim do arquivo | | |

**Escapes aceitos em strings e templates:** `\n` `\t` `\r` `\b` `\f` `\v` `\0`
`\\` `\'` `\"` `` \` `` `\xHH` `\uHHHH` `\u{H…}` e barra invertida seguida de
quebra de linha (continuação de linha).

**Comentários:** `// até o fim da linha` e `/* bloco */`.

### 3.2 Literais dos tipos de dados

| Tipo JS | Literal | Token |
|---|---|---|
| number | `10`, `3.5`, `1e3`, `0xFF`, `NaN`, `Infinity` | `NUMERO` (ou identificador para `NaN`/`Infinity`) |
| string | `"abc"`, `'abc'`, `` `abc ${x}` `` | `STRING`, `TEMPLATE_*` |
| boolean | `true`, `false` | `PALAVRA_RESERVADA` |
| null | `null` | `PALAVRA_RESERVADA` |
| undefined | `undefined` | `IDENTIFICADOR` (variável global) |
| array | `[1, 2, 3]` | símbolos `[` `]` `,` |
| objeto | `{ nome: "Ana", idade: 30 }` | símbolos `{` `}` `:` `,` |
| função | `function (a) {}`, `(a) => a * 2` | `function`, `=>` |

### 3.3 Palavras reservadas

```
break     case      catch     class     const     continue  debugger  default
delete    do        else      export    extends   finally   for       function
if        import    in        instanceof let      new       return    super
switch    this      throw     try       typeof    var       void      while
with      yield     await     null      true      false
```

Palavras com significado apenas em certos contextos, que continuam podendo ser
usadas como nomes: `async` (antes de `function`, de um método ou de uma arrow
function, na mesma linha), `of` (em `for...of`), `get`, `set` e `static` (em
classes). Elas são lidas como `IDENTIFICADOR` e o analisador sintático as
reconhece pelo contexto: `const async = 1` é válido.

### 3.4 Símbolos e operadores

| Categoria | Símbolos |
|---|---|
| Delimitadores | `{` `}` `(` `)` `[` `]` `;` `,` `:` `.` `...` `=>` `?.` |
| Aritméticos | `+` `-` `*` `/` `%` `**` `++` `--` |
| Relacionais | `<` `>` `<=` `>=` `==` `!=` `===` `!==` |
| Lógicos | `&&` `||` `!` `??` |
| Bit a bit | `&` `|` `^` `~` `<<` `>>` `>>>` |
| Atribuição | `=` `+=` `-=` `*=` `/=` `%=` `**=` `<<=` `>>=` `>>>=` `&=` `|=` `^=` `&&=` `||=` `??=` |
| Condicional | `?` `:` |

O analisador sempre escolhe o **maior símbolo possível** (por exemplo `===`
em vez de `==` seguido de `=`), testando a lista do símbolo mais longo para o
mais curto.

### 3.5 Erros léxicos

Exemplos de mensagens:

```
Erro léxico (linha 2, coluna 12): string não foi fechada
Erro léxico (linha 1, coluna 11): caractere inesperado '§'
Erro léxico (linha 4, coluna 1): comentário /* não foi fechado
Erro léxico (linha 2, coluna 19): números com zero à esquerda (010) não são permitidos; para octal use 0o10
Erro léxico (linha 2, coluna 15): escape '\1' não é permitido; use \x ou \u
```

As formas octais do JavaScript antigo (`010`, `"\1"`) são recusadas, como no
modo strict: no Node, fora do modo strict, `010` vale 8, e aceitá-las sem
avisar produziria um valor diferente.

## 4. Análise sintática

O analisador sintático (`Parser.js`) é **descendente recursivo**: para cada
regra da gramática existe um método `analisarXxx()` que verifica o token
atual, consome os tokens da construção e chama os métodos das regras internas.
O resultado é uma árvore sintática abstrata (AST) no formato ESTree, o mesmo
padrão usado por ferramentas de JavaScript.

Técnicas usadas:

* **Lookahead**: `espiar(n)` olha tokens à frente sem consumir. É assim que o
  parser decide, por exemplo, se `(a, b)` é o início de uma arrow function
  (procura o `)` correspondente e verifica se depois vem `=>`).
* **Precedence climbing** para expressões binárias: uma única função trata
  todos os níveis de precedência usando a tabela da seção 4.2.
* **Inserção automática de `;` (ASI)**: o `;` pode ser omitido antes de `}`,
  no fim do arquivo ou quando o próximo token está em outra linha.

### 4.1 Gramática (EBNF)

Convenções: `X*` zero ou mais, `X+` um ou mais, `X?` opcional, `|` alternativa,
`'x'` token literal. Os nomes à direita correspondem aos métodos do `Parser.js`.

```ebnf
(* ---------- Programa e comandos ---------- *)
Programa          = Comando* FIM ;                                        (* analisarPrograma *)

Comando           = Bloco
                  | DeclaracaoVariavel PV
                  | DeclaracaoFuncao
                  | DeclaracaoClasse
                  | If | While | DoWhile | For | Switch | Try
                  | Return | Break | Continue | Throw
                  | Rotulado
                  | ';'
                  | Expressao PV ;                                        (* analisarComando *)

PV                = ';' | (* omitido antes de '}', do fim ou de quebra de linha *) ;

Bloco             = '{' Comando* '}' ;
DeclaracaoVariavel= ('var' | 'let' | 'const') Declarador (',' Declarador)* ;
Declarador        = Padrao ('=' Atribuicao)? ;

If                = 'if' '(' Expressao ')' Comando ('else' Comando)? ;
While             = 'while' '(' Expressao ')' Comando ;
DoWhile           = 'do' Comando 'while' '(' Expressao ')' ';'? ;
For               = 'for' '(' InicioFor? ';' Expressao? ';' Expressao? ')' Comando
                  | 'for' '(' AlvoFor 'of' Atribuicao ')' Comando
                  | 'for' '(' AlvoFor 'in' Expressao ')' Comando ;
InicioFor         = DeclaracaoVariavel | Expressao ;
AlvoFor           = ('var' | 'let' | 'const') Padrao | Padrao ;
Switch            = 'switch' '(' Expressao ')' '{' Caso* '}' ;
Caso              = 'case' Expressao ':' Comando*
                  | 'default' ':' Comando* ;
Try               = 'try' Bloco Catch? Finally? ;                         (* ao menos um dos dois *)
Catch             = 'catch' ('(' Padrao ')')? Bloco ;
Finally           = 'finally' Bloco ;
Return            = 'return' Expressao? PV ;                              (* só dentro de funções *)
Break             = 'break' IDENT? PV ;
Continue          = 'continue' IDENT? PV ;
Throw             = 'throw' Expressao PV ;
Rotulado          = IDENT ':' Comando ;

(* ---------- Funções e classes ---------- *)
DeclaracaoFuncao  = 'async'? 'function' '*'? IDENT Parametros Bloco ;
Parametros        = '(' (Parametro (',' Parametro)*)? ')' ;
Parametro         = PadraoComValor | '...' Padrao ;
DeclaracaoClasse  = 'class' IDENT ('extends' ChamadaOuMembro)? CorpoClasse ;
CorpoClasse       = '{' (MembroClasse | ';')* '}' ;
MembroClasse      = 'static'? ('get' | 'set' | 'async')? '*'? NomePropriedade
                    ( Parametros Bloco                                    (* método *)
                    | ('=' Atribuicao)? PV ) ;                            (* campo  *)
NomePropriedade   = IDENT | PALAVRA_RESERVADA | STRING | NUMERO | '[' Atribuicao ']' ;

(* ---------- Padrões (declaração e desestruturação) ---------- *)
Padrao            = IDENT
                  | '[' (PadraoComValor? ',')* ('...' Padrao)? ']'
                  | '{' (PropPadrao (',' PropPadrao)*)? (',' '...' IDENT)? '}' ;
PropPadrao        = NomePropriedade ':' PadraoComValor
                  | IDENT ('=' Atribuicao)? ;
PadraoComValor    = Padrao ('=' Atribuicao)? ;

(* ---------- Expressões (da menor para a maior precedência) ---------- *)
Expressao         = Atribuicao (',' Atribuicao)* ;
Atribuicao        = ArrowFunction
                  | Yield
                  | Condicional (OpAtribuicao Atribuicao)? ;
OpAtribuicao      = '=' | '+=' | '-=' | '*=' | '/=' | '%=' | '**=' | '<<=' | '>>='
                  | '>>>=' | '&=' | '|=' | '^=' | '&&=' | '||=' | '??=' ;
ArrowFunction     = 'async'? (IDENT | Parametros) '=>' (Bloco | Atribuicao) ;
Yield             = 'yield' ('*'? Atribuicao)? ;                          (* só em function* *)
Condicional       = Binaria ('?' Atribuicao ':' Atribuicao)? ;
Binaria           = Unaria (OpBinario Unaria)* ;                          (* precedência: tabela 4.2 *)
Unaria            = ('!' | '-' | '+' | '~' | 'typeof' | 'void' | 'delete' | 'await') Unaria
                  | ('++' | '--') Unaria
                  | ChamadaOuMembro ('++' | '--')? ;
ChamadaOuMembro   = (New | Primaria) Sufixo* ;
Sufixo            = '.' NomeAposPonto
                  | '?.' (NomeAposPonto | '[' Expressao ']' | Argumentos)
                  | '[' Expressao ']'
                  | Argumentos ;
NomeAposPonto     = IDENT | PALAVRA_RESERVADA ;
New               = 'new' (New | Primaria) ('.' NomeAposPonto | '[' Expressao ']')* Argumentos? ;
Argumentos        = '(' (Argumento (',' Argumento)*)? ')' ;
Argumento         = '...'? Atribuicao ;

Primaria          = NUMERO | STRING | Template
                  | 'true' | 'false' | 'null' | 'this' | 'super'
                  | IDENT
                  | '(' Expressao ')'
                  | Array | Objeto
                  | 'async'? 'function' '*'? IDENT? Parametros Bloco
                  | 'class' IDENT? ('extends' ChamadaOuMembro)? CorpoClasse ;
Template          = TEMPLATE_COMPLETO
                  | TEMPLATE_INICIO Expressao (TEMPLATE_MEIO Expressao)* TEMPLATE_FIM ;
Array             = '[' (ElementoArray? ',')* ElementoArray? ']' ;
ElementoArray     = '...'? Atribuicao ;
Objeto            = '{' (Propriedade (',' Propriedade)*)? ','? '}' ;
Propriedade       = NomePropriedade ':' Atribuicao
                  | IDENT                                                 (* { nome } *)
                  | ('get' | 'set' | 'async')? '*'? NomePropriedade Parametros Bloco
                  | '...' Atribuicao ;
```

### 4.2 Precedência dos operadores binários

| Nível | Operadores | Associatividade |
|---|---|---|
| 1 (menor) | `??` | esquerda |
| 2 | `\|\|` | esquerda |
| 3 | `&&` | esquerda |
| 4 | `\|` | esquerda |
| 5 | `^` | esquerda |
| 6 | `&` | esquerda |
| 7 | `==` `!=` `===` `!==` | esquerda |
| 8 | `<` `>` `<=` `>=` `instanceof` `in` | esquerda |
| 9 | `<<` `>>` `>>>` | esquerda |
| 10 | `+` `-` | esquerda |
| 11 | `*` `/` `%` | esquerda |
| 12 (maior) | `**` | **direita** |

Acima dos binários ficam os unários (`!x`, `-x`, `typeof x`), depois os
pós-fixos (`x++`), as chamadas/acessos (`f(x)`, `obj.prop`, `a[i]`) e por fim
as expressões primárias. Abaixo ficam o condicional `?:`, a atribuição e a
vírgula.

### 4.3 Erros sintáticos

```
Erro sintático (linha 3, coluna 14): expressão esperada mas foi encontrado ';'
Erro sintático (linha 2, coluna 11): esperado ')' mas foi encontrado '{'
Erro sintático (linha 5, coluna 1): esperado ',' ou ')' mas foi encontrado o fim do arquivo
Erro sintático (linha 1, coluna 1): 'return' fora de uma função
Erro sintático (linha 2, coluna 18): '=' em um objeto literal só é permitido em desestruturação; use ':' para definir o valor da propriedade
```

`{ a = 1 }` é lido como objeto e só vira padrão de desestruturação quando
seguido de `=` (`({ a = 1 } = obj)`). Por isso a verificação de inicializadores
que sobraram em objetos literais é feita ao final da análise do programa.

Na geração de código, usar uma variável `let`/`const` (ou uma classe) antes
da sua declaração é recusado com uma mensagem própria:

```
Erro: 'limite' foi usada antes da sua declaração (variáveis let/const e classes só podem ser usadas depois de declaradas) (linha 2, coluna 13)
```

## 5. Geração de código

O gerador percorre a AST usando o **padrão Visitor**: para cada tipo de nó
(`IfStatement`, `BinaryExpression`, ...) existe uma função em `src/visitors/`
que devolve o código Rust correspondente.

### 5.1 Representação dos valores (runtime.rs)

Rust é estaticamente tipado e JavaScript não. Por isso o código gerado usa um
tipo único para todos os valores:

```rust
pub enum JsValue {
    Undefined, Null,
    Number(f64), String(String), Boolean(bool),
    Array(Rc<RefCell<Vec<JsVar>>>),      // compartilhado: arrays são referências
    Object(Rc<RefCell<JsObject>>),        // compartilhado: objetos são referências
    Function(Rc<JsFunction>),
}
pub type JsVar = Rc<RefCell<JsValue>>;    // uma "célula" de variável
```

* Cada variável JS é uma célula `JsVar`. `Rc` (contador de referências)
  permite que closures guardem a mesma variável; `RefCell` permite alterar o
  valor mesmo com várias referências.
* **Primitivos são copiados** na atribuição (`let m = n; m = 5` não altera
  `n`): o gerador usa `rt::copy` / `rt::assign`, que copiam o `JsValue`.
* **Arrays e objetos são compartilhados**: o `JsValue` deles guarda outro
  `Rc`, então copiar o valor copia só a referência (`objB.valor = 20` também
  muda `objA`).
* **Desestruturação também copia**: em `let { x } = obj` (ou `let [a] = lista`,
  ou um parâmetro `function f({ x })`), a variável recebe uma cópia do valor
  da propriedade, então `x = 5` não altera `obj.x`.
* **Ordem de avaliação**: o gerador passa variáveis ao runtime por referência
  (`&x`). Quando um operando avaliado depois pode alterar a variável (chamada
  de função, atribuição, `++`/`--`), o valor é copiado antes. Assim
  `i + i++` e `total + inc()` dão o mesmo resultado que no Node.
* **Strings** são `String` do Rust (UTF-8), mas posições e tamanhos seguem o
  JS e são contados em unidades UTF-16: `"a😀b".length === 4` e
  `"a😀b".indexOf("b") === 3`. Percorrer a string (`for...of`, `[...s]`)
  visita pontos de código, como em JS.
* Os operadores seguem as regras do JS (`"1" + 2 === "12"`, `"3" * "4" === 12`,
  `0 == false`, `NaN !== NaN`), implementados em `rt::add`, `rt::eq` etc.
* `console.log` formata os valores exatamente como o Node.js
  (`[ 1, 2, 3 ]`, `{ nome: 'Ana' }`, quebra de linha em objetos longos).

### 5.2 Exemplos de tradução

| JavaScript | Rust gerado |
|---|---|
| `let x = 10;` | `let x = rt::new_num(10.0);` |
| `x = x + 1;` | `rt::assign(&x, &rt::add(&x, &rt::new_num(1.0)));` |
| `console.log("Oi", x);` | `rt::log(&[&rt::new_str("Oi"), &x]);` |
| `prompt("Nome: ")` | `rt::prompt(&[&rt::new_str("Nome: ")])` |
| `if (a > b) {...} else {...}` | `if rt::is_truthy(&rt::gt(&a, &b)) {...} else {...}` |
| `a && b` | `{ let __l = a.clone(); if !rt::is_truthy(&__l) { __l } else { b.clone() } }` |
| `while (c) {...}` | `while rt::is_truthy(&c) {...}` |
| `for (let i = 0; i < n; i++) {...}` | bloco com `let i`, `while` e o incremento no fim |
| `for (const x of lista)` | `for __item in rt::iter(&lista) { let x = rt::copy(&__item); ... }` |
| `break` / `continue` | `break 'l1` / `continue 'l1` (laços rotulados do Rust) |
| `switch` | bloco rotulado `'sw1: { ... }` que calcula o índice do caso e executa os casos a partir dele (fallthrough) |
| `function f(a, b) {...}` | `rt::new_func("f", move \|this_, args\| { let a = rt::arg(&args, 0); ... })` |
| `obj.metodo(1)` | `rt::call_method(&obj, "metodo", vec![rt::new_num(1.0)])` |
| `throw new Error("x")` | `rt::throw(&rt::construct(&rt::global("Error"), vec![...]))` |
| `try {...} catch (e) {...}` | `rt::try_block(\|\| {...})` + `match` no resultado |
| `class A extends B {...}` | `rt::new_class("A", Some(&B), ...)` + `rt::define_method(...)` |

### 5.3 Funções, closures e recursão

Funções viram closures Rust (`move |this_, args| { ... }`). As variáveis
externas usadas pela função são clonadas antes (`let x = x.clone();`), o que
copia apenas o `Rc`: a closure e o código de fora continuam enxergando a
mesma variável. Funções declaradas com `function` são "içadas" (hoisting) para
o início do bloco, então podem ser chamadas antes da declaração e podem chamar
a si mesmas (recursão) ou umas às outras.

O runtime conta as chamadas aninhadas. Ao passar de 10 mil (próximo ao limite
do Node), lança `RangeError: Maximum call stack size exceeded`, que pode ser
capturado com `try/catch`, em vez de deixar a pilha do Rust estourar.

O `this` segue a semântica do **modo strict**: chamar uma função sem objeto
(`const g = obj.metodo; g()`) faz `this` ser `undefined`. O Node, ao executar
um script fora do modo strict, usaria o objeto global.

### 5.4 Exceções

`throw` gera um `panic` especial do Rust guardando o valor lançado;
`rt::try_block` usa `std::panic::catch_unwind` para capturá-lo e devolve
`Err(valor)` ao `catch`. O `finally` sempre executa e é gerado uma única vez:
o resultado do `try`/`catch` fica guardado, o `finally` executa e só depois o
erro pendente é relançado. Um `return`/`break`/`continue` de dentro do `try`
é repassado para fora através do tipo `rt::Flow`.

### 5.5 Assincronismo

`setTimeout`/`setInterval` e Promises usam um laço de eventos executado ao
final do programa (como no Node.js). Funções `async` e generators
(`function*`) são executados como co-rotinas: cada uma roda em uma thread
própria, mas **apenas uma executa por vez** (passam o controle através de
canais), então o comportamento é o mesmo do JavaScript.

## 6. Comandos suportados

| Requisito | Suporte |
|---|---|
| Declaração/atribuição de variáveis | `var`, `let`, `const`, `=`, `+=`, `-=`, `*=`, `/=`, `%=`, `**=`, `??=` ..., desestruturação |
| Entrada e saída padrão | `prompt()` (lê uma linha), `console.log`, `console.error` |
| Expressões aritméticas | `+ - * / % **`, `++ --`, precedência e parênteses |
| Expressões lógicas | `&&` (E), `\|\|` (OU), `!` (NÃO), `??` |
| Condicionais | `if/else`, `switch/case/default`, operador `? :` |
| Repetição | `for`, `while`, `do...while`, `for...of`, `for...in`, `break`, `continue`, rótulos |
| Funções | `function`, arrow functions, parâmetros posicionais, valores padrão, `...rest`, recursão, closures |
| Outros | arrays, objetos, classes com herança, exceções, template strings, `Math`, `JSON`, `Map`, `Set`, Promises, `async/await`, generators |

**Não suportado** (o transpilador mostra uma mensagem de erro clara):
expressões regulares, getters/setters, campos privados (`#x`), `import`/`export`,
BigInt, `with`, template strings com tag, `super[expressão]`.

Atribuições a `super.propriedade` são suportadas: `super.x = v` grava em
`this`, e as formas compostas (`super.x += v`, `super.x++`) leem o valor atual
no protótipo da classe pai.

## 7. Como executar

Pré-requisitos: [Node.js](https://nodejs.org/) e [Rust](https://www.rust-lang.org/tools/install).

```bash
git clone https://github.com/JMarcelooo/Compiladores
cd Compiladores/Transpilador

# Transpilar (gera imc.rs e runtime.rs na mesma pasta)
node transpilador.js exemplos/imc.js saida/imc.rs

# Compilar e executar
rustc saida/imc.rs -o saida/imc
./saida/imc            # Linux/Mac
saida\imc.exe          # Windows
```

Quando executado em um terminal, o programa espera Enter antes de fechar
(útil ao abrir com dois cliques no Windows).

### Testes

```bash
npm test                         # ou: node testes/executar_testes.js
node testes/executar_testes.js 07   # só os testes com "07" no nome
```

A suíte transpila cada programa de `testes/casos/` e dos exemplos do
repositório (incluindo os da 1ª unidade em `../exemplos/`), compila com
`rustc`, executa e compara a saída com a do Node.js. Também verifica que os
programas de `testes/erros/` são recusados com a mensagem de erro esperada.
