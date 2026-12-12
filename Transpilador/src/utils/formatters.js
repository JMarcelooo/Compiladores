// Funções auxiliares de formatação do código Rust gerado.

/** Literal f64 do Rust a partir de um número JS. */
function toRustFloat(value) {
    if (Number.isNaN(value)) return 'f64::NAN';
    if (value === Infinity) return 'f64::INFINITY';
    let str = String(value);
    if (!str.includes('.') && !str.includes('e')) str += '.0';
    return str;
}

function toRustVec(items) {
    if (!items || items.length === 0) return 'vec![]';
    return `vec![${items.join(', ')}]`;
}

/** Conteúdo de um literal de string Rust ("..."), com os escapes necessários. */
function escapeRustString(str) {
    let out = '';
    for (const ch of str) {
        const code = ch.codePointAt(0);
        if (ch === '\\') out += '\\\\';
        else if (ch === '"') out += '\\"';
        else if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '\\r';
        else if (ch === '\t') out += '\\t';
        else if (ch === '\0') out += '\\0';
        else if (code >= 0xd800 && code <= 0xdfff) out += '\\u{fffd}';
        else if (code < 0x20 || code === 0x7f) out += `\\u{${code.toString(16)}}`;
        else out += ch;
    }
    return out;
}

function rustString(str) {
    return `"${escapeRustString(str)}"`;
}

/** Texto de um format!() do Rust (chaves precisam ser duplicadas). */
function escapeFormatString(str) {
    return escapeRustString(str).replace(/\{/g, '{{').replace(/\}/g, '}}');
}

const RUST_RESERVED = new Set([
    'as', 'break', 'const', 'continue', 'crate', 'else', 'enum', 'extern', 'false', 'fn', 'for',
    'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return',
    'self', 'Self', 'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use', 'where',
    'while', 'async', 'await', 'dyn', 'abstract', 'become', 'box', 'do', 'final', 'macro',
    'override', 'priv', 'typeof', 'unsized', 'virtual', 'yield', 'try', 'gen', 'union',
    // nomes usados pelo próprio código gerado
    'Some', 'None', 'Ok', 'Err', 'rt', 'args', 'this_', 'JsVar', 'Vec', 'String', 'Box', 'Option',
    'Result', 'f64', 'usize', 'main', 'arguments_',
]);

/** Nome Rust para um identificador JS. */
function rustIdent(name) {
    let n = name.replace(/\$/g, '_S_');
    if (RUST_RESERVED.has(n) || n === '_' || n.startsWith('__') || /^js_/.test(n)) n = `js_${n}`;
    return n;
}

/**
 * Reindenta o código gerado. Cada linha que deixa chaves, colchetes ou
 * parênteses abertos aumenta um nível (mesmo que abra mais de um), e o
 * nível volta quando todos eles são fechados. Strings são ignoradas.
 */
function reindent(code, unit = '    ') {
    const out = [];
    const stack = []; // número da linha de cada abertura pendente
    const lines = code.split('\n');
    const levelOf = () => new Set(stack).size;
    lines.forEach((raw, lineNo) => {
        const line = raw.trim();
        if (line === '') { out.push(''); return; }
        let inStr = false;
        let indented = false;
        let started = false;
        for (let i = 0; i < line.length; i++) {
            const c = line[i];
            if (inStr) {
                if (c === '\\') { i++; continue; }
                if (c === '"') inStr = false;
                continue;
            }
            const isClose = c === '}' || c === ')' || c === ']';
            if (!started && !isClose) {
                started = true;
                out.push(unit.repeat(levelOf()) + line);
                indented = true;
            }
            if (c === '"') { inStr = true; continue; }
            if (c === '{' || c === '(' || c === '[') stack.push(lineNo);
            else if (isClose) stack.pop();
        }
        if (!indented) out.push(unit.repeat(levelOf()) + line);
    });
    return out.join('\n');
}

module.exports = {
    toRustFloat,
    toRustVec,
    escapeRustString,
    escapeFormatString,
    rustString,
    rustIdent,
    reindent,
};
