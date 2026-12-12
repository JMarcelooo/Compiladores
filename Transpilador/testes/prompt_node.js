// O Node.js não tem a função prompt() dos navegadores. Este arquivo cria uma
// versão síncrona que lê uma linha da entrada padrão, para que os testes
// possam comparar a saída do Node com a do programa Rust gerado.
const fs = require('fs');

globalThis.prompt = function prompt(mensagem) {
    if (mensagem !== undefined) process.stdout.write(String(mensagem));
    const bytes = [];
    const buffer = Buffer.alloc(1);
    while (true) {
        let lidos = 0;
        try {
            lidos = fs.readSync(0, buffer, 0, 1);
        } catch (e) {
            if (e.code === 'EAGAIN') continue;
            if (e.code === 'EOF') break;
            throw e;
        }
        if (lidos === 0) {
            if (bytes.length === 0) return null;
            break;
        }
        if (buffer[0] === 10) break;
        bytes.push(buffer[0]);
    }
    return Buffer.from(bytes).toString('utf8').replace(/\r$/, '');
};
