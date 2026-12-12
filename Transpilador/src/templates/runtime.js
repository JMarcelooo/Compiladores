// O runtime Rust fica em runtime.rs (mais fácil de editar e testar);
// este módulo apenas lê o arquivo para que o transpilador o copie para a
// pasta de saída junto com o código gerado.
const fs = require('fs');
const path = require('path');

module.exports = fs.readFileSync(path.join(__dirname, 'runtime.rs'), 'utf8');
