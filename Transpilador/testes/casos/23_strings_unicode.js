// Strings JS contam posições em unidades UTF-16: um emoji ocupa duas.
// length, índices e os métodos de string precisam concordar entre si.

const s = "a😀b👍c";
console.log(s.length, s.indexOf("b"), s.lastIndexOf("c"), s.indexOf("👍"));
console.log(s.slice(1, 3), s.substring(3, 4), s.substr(6, 2), s.at(-1), s.charAt(3));
console.log(s.charCodeAt(1), s.charCodeAt(2), s.codePointAt(1), s.codePointAt(4));
console.log(s.includes("👍", 4), s.includes("👍", 6), s.startsWith("b", 3), s.endsWith("😀", 3));
console.log([...s].length, Object.keys("a😀").length);
console.log("ação".padStart(6, "*"), "x".padEnd(4, "ab"), "😀😀".lastIndexOf("😀"));
console.log("abcabc".lastIndexOf("c", 4), "abc".indexOf("", 10), "abc".lastIndexOf(""), "abc".includes("c", 3));
console.log("a😀b".replace("b", (m, pos) => `[${pos}]`));
for (const c of "x😀y") console.log(c, c.length);
const palavra = "çãé";
console.log(palavra.length, palavra[1], palavra.toUpperCase(), palavra.split(""));
