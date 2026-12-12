const { toRustFloat, rustString, escapeFormatString } = require('../utils/formatters');

module.exports = {
    NumericLiteral(node) {
        return `rt::new_num(${toRustFloat(node.value)})`;
    },

    StringLiteral(node) {
        return `rt::new_str(${rustString(node.value)})`;
    },

    BooleanLiteral(node) {
        return `rt::new_bool(${node.value})`;
    },

    NullLiteral() {
        return 'rt::new_null()';
    },

    /** `texto ${expr}` vira format!("texto {}", rt::to_str(&expr)) */
    TemplateLiteral(node, t) {
        let fmt = '';
        const args = [];
        node.quasis.forEach((quasi, i) => {
            const text = quasi.value.cooked ?? quasi.value.raw;
            fmt += escapeFormatString(text);
            if (!quasi.tail) {
                fmt += '{}';
                args.push(`rt::to_str(${t.ref(node.expressions[i])})`);
            }
        });
        if (args.length === 0) return `rt::new_str("${fmt.replace(/\{\{/g, '{').replace(/\}\}/g, '}')}")`;
        return `rt::new_string(format!("${fmt}", ${args.join(', ')}))`;
    },
};
