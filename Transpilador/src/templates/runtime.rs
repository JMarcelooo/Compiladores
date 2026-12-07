// --- ARQUIVO GERADO AUTOMATICAMENTE: runtime.rs ---
// Biblioteca de execução usada pelo código Rust gerado pelo Transpilador JS -> Rust.
//
// Modelo de valores:
//   * Toda variável JS é uma "célula" `JsVar = Rc<RefCell<JsValue>>`.
//   * Primitivos (number, string, boolean, null, undefined) são COPIADOS ao
//     serem atribuídos (`copy`/`assign`), como em JS.
//   * Arrays, objetos e funções guardam um `Rc` interno, então copiar o valor
//     copia apenas a referência: duas variáveis apontam para o mesmo objeto.
//   * Exceções JS (`throw`) viram um `panic` especial que é capturado por
//     `try_block` (try/catch/finally).
//   * Generators e funções async rodam como co-rotinas (uma thread por
//     co-rotina, executando uma de cada vez, nunca em paralelo).
#![allow(dead_code, unused_variables, unused_mut, unused_imports, non_snake_case)]

use std::any::Any;
use std::cell::{Cell, RefCell};
use std::io::{self, BufRead, IsTerminal, Write};
use std::panic::{self, AssertUnwindSafe};
use std::rc::Rc;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::time::{Duration, Instant};

// =====================================================================
// Tipos
// =====================================================================

pub type JsVar = Rc<RefCell<JsValue>>;
pub type ObjRef = Rc<RefCell<JsObject>>;
pub type NativeCode = dyn Fn(JsVar, Vec<JsVar>) -> JsVar;

#[derive(Clone)]
pub enum JsValue {
    Undefined,
    Null,
    Number(f64),
    String(String),
    Boolean(bool),
    Array(Rc<RefCell<Vec<JsVar>>>),
    Object(ObjRef),
    Function(Rc<JsFunction>),
}

#[derive(Clone, Copy, PartialEq)]
pub enum FnKind {
    Normal,
    Arrow,
    Method,
    Class,
    Generator,
    Async,
}

pub struct JsFunction {
    pub name: String,
    pub kind: FnKind,
    pub code: Box<NativeCode>,
    /// Propriedades da função (ex.: `prototype` e membros `static`).
    pub props: RefCell<Vec<(String, JsVar)>>,
    /// Superclasse (apenas para classes com `extends`).
    pub parent: Option<JsVar>,
    /// Classe que não define `constructor` (usa o construtor padrão).
    pub default_ctor: bool,
}

pub enum Internal {
    None,
    Error,
    Generator(Rc<Coroutine>),
    Promise(Rc<RefCell<PromiseState>>),
    Map(Vec<(JsVar, JsVar)>),
    Set(Vec<JsVar>),
}

pub struct JsObject {
    pub props: Vec<(String, JsVar)>,
    pub proto: Option<ObjRef>,
    pub class_name: Option<String>,
    pub internal: Internal,
}

impl JsObject {
    pub fn plain() -> JsObject {
        JsObject { props: Vec::new(), proto: None, class_name: None, internal: Internal::None }
    }
    pub fn get_own(&self, key: &str) -> Option<JsVar> {
        self.props.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
    }
    pub fn has_own(&self, key: &str) -> bool {
        self.props.iter().any(|(k, _)| k == key)
    }
    /// Insere respeitando a ordem de chaves do JS: índices inteiros primeiro
    /// (em ordem crescente), depois as demais na ordem de inserção.
    pub fn put(&mut self, key: &str, val: JsVar) {
        if let Some(slot) = self.props.iter_mut().find(|(k, _)| k == key) {
            slot.1 = val;
            return;
        }
        if let Some(idx) = array_index(key) {
            let mut pos = 0;
            while pos < self.props.len() {
                match array_index(&self.props[pos].0) {
                    Some(other) if other < idx => pos += 1,
                    _ => break,
                }
            }
            self.props.insert(pos, (key.to_string(), val));
        } else {
            self.props.push((key.to_string(), val));
        }
    }
    pub fn remove(&mut self, key: &str) -> bool {
        let before = self.props.len();
        self.props.retain(|(k, _)| k != key);
        before != self.props.len()
    }
}

fn array_index(key: &str) -> Option<u64> {
    if key.is_empty() || key.len() > 15 || !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if key.len() > 1 && key.starts_with('0') {
        return None;
    }
    key.parse().ok()
}

/// Resultado de um bloco `try` (ou do corpo de um bloco que pode desviar o
/// fluxo para fora dele): terminou normalmente, executou `return`, ou
/// precisa executar um `break`/`continue` identificado por um número.
pub enum Flow {
    Normal,
    Return(JsVar),
    Jump(u32),
}

/// Estado global compartilhado. O programa JS nunca executa em paralelo
/// (as co-rotinas passam o controle uma para a outra através de canais),
/// então apenas uma thread acessa estes dados por vez.
struct Shared<T>(RefCell<T>);
unsafe impl<T> Sync for Shared<T> {}

/// Permite mover valores com `Rc` para a thread de uma co-rotina.
/// Seguro aqui porque só uma thread executa código JS por vez.
struct SendBox<T>(T);
unsafe impl<T> Send for SendBox<T> {}

// =====================================================================
// Construtores de valores
// =====================================================================

pub fn wrap(v: JsValue) -> JsVar { Rc::new(RefCell::new(v)) }
pub fn new_undefined() -> JsVar { wrap(JsValue::Undefined) }
pub fn new_null() -> JsVar { wrap(JsValue::Null) }
pub fn new_num(n: f64) -> JsVar { wrap(JsValue::Number(n)) }
pub fn new_str(s: &str) -> JsVar { wrap(JsValue::String(s.to_string())) }
pub fn new_string(s: String) -> JsVar { wrap(JsValue::String(s)) }
pub fn new_bool(b: bool) -> JsVar { wrap(JsValue::Boolean(b)) }

pub fn new_array(items: Vec<JsVar>) -> JsVar {
    let items = items.iter().map(copy).collect();
    wrap(JsValue::Array(Rc::new(RefCell::new(items))))
}

pub fn new_object(props: Vec<(&str, JsVar)>) -> JsVar {
    let mut o = JsObject::plain();
    for (k, v) in props {
        o.put(k, copy(&v));
    }
    wrap(JsValue::Object(Rc::new(RefCell::new(o))))
}

fn obj_from(o: JsObject) -> JsVar { wrap(JsValue::Object(Rc::new(RefCell::new(o)))) }

fn make_func(name: &str, kind: FnKind, code: Box<NativeCode>) -> JsVar {
    wrap(JsValue::Function(Rc::new(JsFunction {
        name: name.to_string(),
        kind,
        code,
        props: RefCell::new(Vec::new()),
        parent: None,
        default_ctor: false,
    })))
}

/// `function nome(...) {...}` e `function (...) {...}`
pub fn new_func<F: Fn(JsVar, Vec<JsVar>) -> JsVar + 'static>(name: &str, f: F) -> JsVar {
    make_func(name, FnKind::Normal, Box::new(f))
}
/// `(...) => ...`
pub fn new_arrow<F: Fn(JsVar, Vec<JsVar>) -> JsVar + 'static>(name: &str, f: F) -> JsVar {
    make_func(name, FnKind::Arrow, Box::new(f))
}
/// Métodos de objetos e classes.
pub fn new_method<F: Fn(JsVar, Vec<JsVar>) -> JsVar + 'static>(name: &str, f: F) -> JsVar {
    make_func(name, FnKind::Method, Box::new(f))
}
/// `function* nome() {...}`: chamar a função cria um objeto generator.
pub fn new_generator_func<F: Fn(JsVar, Vec<JsVar>) -> JsVar + 'static>(name: &str, f: F) -> JsVar {
    let body: Rc<NativeCode> = Rc::new(f);
    make_func(name, FnKind::Generator, Box::new(move |this: JsVar, args: Vec<JsVar>| {
        let body = body.clone();
        let co = Coroutine::new(Box::new(move || body(this.clone(), args.clone())));
        let mut o = JsObject::plain();
        o.class_name = Some("Object [Generator]".to_string());
        o.internal = Internal::Generator(Rc::new(co));
        obj_from(o)
    }))
}
/// `async function nome() {...}` e `async () => ...`: retorna uma Promise.
pub fn new_async_func<F: Fn(JsVar, Vec<JsVar>) -> JsVar + 'static>(name: &str, f: F) -> JsVar {
    let body: Rc<NativeCode> = Rc::new(f);
    make_func(name, FnKind::Async, Box::new(move |this: JsVar, args: Vec<JsVar>| {
        let body = body.clone();
        let co = Rc::new(Coroutine::new(Box::new(move || body(this.clone(), args.clone()))));
        let promise = new_promise_value();
        async_step(co, promise.clone(), ResumeMsg::Next(new_undefined()));
        promise
    }))
}

pub fn native<F: Fn(JsVar, Vec<JsVar>) -> JsVar + 'static>(name: &str, f: F) -> JsVar {
    make_func(name, FnKind::Normal, Box::new(f))
}

/// Cópia de um valor para uma nova célula (primitivos são copiados,
/// objetos/arrays/funções continuam sendo a mesma referência).
pub fn copy(v: &JsVar) -> JsVar { wrap(v.borrow().clone()) }

/// `destino = origem`
pub fn assign(dest: &JsVar, src: &JsVar) -> JsVar {
    let val = src.borrow().clone();
    *dest.borrow_mut() = val;
    copy(dest)
}

/// Lê o parâmetro `i` de uma chamada de função (undefined se ausente).
pub fn arg(args: &[JsVar], i: usize) -> JsVar {
    match args.get(i) {
        Some(v) => copy(v),
        None => new_undefined(),
    }
}
/// Parâmetro rest: `function f(a, ...resto)`
pub fn rest_args(args: &[JsVar], from: usize) -> JsVar {
    new_array(args.iter().skip(from).cloned().collect())
}

// =====================================================================
// Conversões
// =====================================================================

pub fn is_truthy(val: &JsVar) -> bool {
    match &*val.borrow() {
        JsValue::Boolean(b) => *b,
        JsValue::Number(n) => *n != 0.0 && !n.is_nan(),
        JsValue::String(s) => !s.is_empty(),
        JsValue::Null | JsValue::Undefined => false,
        _ => true,
    }
}

pub fn is_nullish(val: &JsVar) -> bool {
    matches!(&*val.borrow(), JsValue::Null | JsValue::Undefined)
}

pub fn number_to_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".to_string();
    }
    if n.is_infinite() {
        return if n > 0.0 { "Infinity".to_string() } else { "-Infinity".to_string() };
    }
    if n == 0.0 {
        return "0".to_string();
    }
    let a = n.abs();
    if a >= 1e21 || a < 1e-6 {
        let s = format!("{:e}", n);
        if let Some(pos) = s.find('e') {
            let (m, e) = s.split_at(pos);
            let e = &e[1..];
            if e.starts_with('-') {
                return format!("{}e{}", m, e);
            }
            return format!("{}e+{}", m, e);
        }
        return s;
    }
    format!("{}", n)
}

fn parse_js_number(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() {
        return 0.0;
    }
    let (neg, body) = if let Some(r) = t.strip_prefix('-') { (true, r) } else if let Some(r) = t.strip_prefix('+') { (false, r) } else { (false, t) };
    let lower = body.to_ascii_lowercase();
    let radix = if lower.starts_with("0x") { 16 } else if lower.starts_with("0o") { 8 } else if lower.starts_with("0b") { 2 } else { 10 };
    if radix != 10 {
        if neg || t.starts_with('+') {
            return f64::NAN;
        }
        return match u64::from_str_radix(&lower[2..], radix) { Ok(v) => v as f64, Err(_) => f64::NAN };
    }
    let v = if body == "Infinity" {
        f64::INFINITY
    } else if body.chars().all(|c| c.is_ascii_digit() || c == '.' || c == 'e' || c == 'E' || c == '+' || c == '-') && !body.is_empty() && body != "." {
        match body.parse::<f64>() { Ok(v) => v, Err(_) => f64::NAN }
    } else {
        f64::NAN
    };
    if neg { -v } else { v }
}

pub fn to_number(v: &JsVar) -> f64 {
    let val = v.borrow().clone();
    match val {
        JsValue::Number(n) => n,
        JsValue::Boolean(b) => if b { 1.0 } else { 0.0 },
        JsValue::Null => 0.0,
        JsValue::Undefined => f64::NAN,
        JsValue::String(s) => parse_js_number(&s),
        JsValue::Array(_) | JsValue::Object(_) => {
            let p = to_primitive(v, false);
            if matches!(&*p.borrow(), JsValue::Array(_) | JsValue::Object(_)) { f64::NAN } else { to_number(&p) }
        }
        JsValue::Function(_) => f64::NAN,
    }
}

/// Conversão `String(valor)` do JS (usada em template strings e concatenação).
pub fn to_str(v: &JsVar) -> String {
    let val = v.borrow().clone();
    match val {
        JsValue::Undefined => "undefined".to_string(),
        JsValue::Null => "null".to_string(),
        JsValue::Number(n) => number_to_string(n),
        JsValue::String(s) => s,
        JsValue::Boolean(b) => b.to_string(),
        JsValue::Array(arr) => {
            let items: Vec<JsVar> = arr.borrow().clone();
            items.iter().map(|x| if is_nullish(x) { String::new() } else { to_str(x) }).collect::<Vec<_>>().join(",")
        }
        JsValue::Object(_) => {
            let p = to_primitive(v, true);
            let is_obj = matches!(&*p.borrow(), JsValue::Object(_));
            if is_obj { "[object Object]".to_string() } else { to_str(&p) }
        }
        JsValue::Function(f) => function_source(&f),
    }
}

fn function_source(f: &JsFunction) -> String {
    match f.kind {
        FnKind::Class => format!("class {} {{ }}", f.name),
        _ => format!("function {}() {{ [native code] }}", f.name),
    }
}

/// ToPrimitive: chama `toString()`/`valueOf()` definidos pelo usuário ou
/// produz a representação padrão de erros e objetos.
fn to_primitive(v: &JsVar, prefer_string: bool) -> JsVar {
    let o = match &*v.borrow() {
        JsValue::Object(o) => o.clone(),
        JsValue::Array(_) => return new_string(to_str(v)),
        _ => return v.clone(),
    };
    let order = if prefer_string { ["toString", "valueOf"] } else { ["valueOf", "toString"] };
    for name in order {
        if let Some(f) = obj_lookup(&o, name) {
            if is_callable(&f) {
                let r = call_this(&f, v.clone(), vec![]);
                if !matches!(&*r.borrow(), JsValue::Object(_) | JsValue::Array(_)) {
                    return r;
                }
            }
        }
    }
    if is_error_obj(&o) {
        let name = to_str(&get(v, "name"));
        let msg = to_str(&get(v, "message"));
        return new_string(if msg.is_empty() { name } else { format!("{}: {}", name, msg) });
    }
    v.clone()
}

fn is_error_obj(o: &ObjRef) -> bool {
    let mut cur = Some(o.clone());
    while let Some(c) = cur {
        if matches!(c.borrow().internal, Internal::Error) {
            return true;
        }
        cur = c.borrow().proto.clone();
    }
    false
}

pub fn is_callable(v: &JsVar) -> bool { matches!(&*v.borrow(), JsValue::Function(_)) }

fn to_int(v: &JsVar) -> i64 {
    let n = to_number(v);
    if n.is_nan() { 0 } else if n.is_infinite() { if n > 0.0 { i64::MAX } else { i64::MIN } } else { n.trunc() as i64 }
}

fn to_i32(v: &JsVar) -> i32 {
    let n = to_number(v);
    if !n.is_finite() {
        return 0;
    }
    let m = n.trunc().rem_euclid(4294967296.0);
    (m as u32) as i32
}

pub fn typeof_str(v: &JsVar) -> &'static str {
    match &*v.borrow() {
        JsValue::Undefined => "undefined",
        JsValue::Null => "object",
        JsValue::Number(_) => "number",
        JsValue::String(_) => "string",
        JsValue::Boolean(_) => "boolean",
        JsValue::Array(_) | JsValue::Object(_) => "object",
        JsValue::Function(_) => "function",
    }
}
pub fn typeof_js(v: &JsVar) -> JsVar { new_str(typeof_str(v)) }

// =====================================================================
// Operadores
// =====================================================================

pub fn add(a: &JsVar, b: &JsVar) -> JsVar {
    if let (JsValue::Number(x), JsValue::Number(y)) = (&*a.borrow(), &*b.borrow()) {
        return new_num(x + y);
    }
    let pa = to_primitive(a, false);
    let pb = to_primitive(b, false);
    let is_str = |v: &JsVar| matches!(&*v.borrow(), JsValue::String(_) | JsValue::Object(_) | JsValue::Array(_) | JsValue::Function(_));
    if is_str(&pa) || is_str(&pb) {
        new_string(format!("{}{}", to_str(&pa), to_str(&pb)))
    } else {
        new_num(to_number(&pa) + to_number(&pb))
    }
}
pub fn sub(a: &JsVar, b: &JsVar) -> JsVar { new_num(to_number(a) - to_number(b)) }
pub fn mul(a: &JsVar, b: &JsVar) -> JsVar { new_num(to_number(a) * to_number(b)) }
pub fn div(a: &JsVar, b: &JsVar) -> JsVar { new_num(to_number(a) / to_number(b)) }
/// `%` em JS tem o sinal do dividendo, igual ao `%` de f64 em Rust.
pub fn rem(a: &JsVar, b: &JsVar) -> JsVar { new_num(to_number(a) % to_number(b)) }
pub fn pow(a: &JsVar, b: &JsVar) -> JsVar {
    let (x, y) = (to_number(a), to_number(b));
    if y.is_nan() || ((x == 1.0 || x == -1.0) && y.is_infinite()) {
        return new_num(f64::NAN);
    }
    new_num(x.powf(y))
}
pub fn neg(a: &JsVar) -> JsVar { new_num(-to_number(a)) }
pub fn plus(a: &JsVar) -> JsVar { new_num(to_number(a)) }
pub fn not(a: &JsVar) -> JsVar { new_bool(!is_truthy(a)) }
pub fn bit_and(a: &JsVar, b: &JsVar) -> JsVar { new_num((to_i32(a) & to_i32(b)) as f64) }
pub fn bit_or(a: &JsVar, b: &JsVar) -> JsVar { new_num((to_i32(a) | to_i32(b)) as f64) }
pub fn bit_xor(a: &JsVar, b: &JsVar) -> JsVar { new_num((to_i32(a) ^ to_i32(b)) as f64) }
pub fn bit_not(a: &JsVar) -> JsVar { new_num((!to_i32(a)) as f64) }
pub fn shl(a: &JsVar, b: &JsVar) -> JsVar { new_num(to_i32(a).wrapping_shl((to_i32(b) & 31) as u32) as f64) }
pub fn shr(a: &JsVar, b: &JsVar) -> JsVar { new_num((to_i32(a) >> (to_i32(b) & 31)) as f64) }
pub fn ushr(a: &JsVar, b: &JsVar) -> JsVar { new_num(((to_i32(a) as u32) >> ((to_i32(b) & 31) as u32)) as f64) }

fn compare(a: &JsVar, b: &JsVar) -> Option<std::cmp::Ordering> {
    let pa = to_primitive(a, false);
    let pb = to_primitive(b, false);
    if let (JsValue::String(x), JsValue::String(y)) = (&*pa.borrow(), &*pb.borrow()) {
        let xa: Vec<u16> = x.encode_utf16().collect();
        let ya: Vec<u16> = y.encode_utf16().collect();
        return Some(xa.cmp(&ya));
    }
    to_number(&pa).partial_cmp(&to_number(&pb))
}
pub fn lt(a: &JsVar, b: &JsVar) -> JsVar { new_bool(compare(a, b) == Some(std::cmp::Ordering::Less)) }
pub fn gt(a: &JsVar, b: &JsVar) -> JsVar { new_bool(compare(a, b) == Some(std::cmp::Ordering::Greater)) }
pub fn lte(a: &JsVar, b: &JsVar) -> JsVar { new_bool(matches!(compare(a, b), Some(std::cmp::Ordering::Less | std::cmp::Ordering::Equal))) }
pub fn gte(a: &JsVar, b: &JsVar) -> JsVar { new_bool(matches!(compare(a, b), Some(std::cmp::Ordering::Greater | std::cmp::Ordering::Equal))) }

fn same_ref(a: &JsValue, b: &JsValue) -> bool {
    match (a, b) {
        (JsValue::Array(x), JsValue::Array(y)) => Rc::ptr_eq(x, y),
        (JsValue::Object(x), JsValue::Object(y)) => Rc::ptr_eq(x, y),
        (JsValue::Function(x), JsValue::Function(y)) => Rc::ptr_eq(x, y),
        _ => false,
    }
}

pub fn strict_equals(a: &JsVar, b: &JsVar) -> bool {
    let (x, y) = (a.borrow(), b.borrow());
    match (&*x, &*y) {
        (JsValue::Number(n1), JsValue::Number(n2)) => n1 == n2,
        (JsValue::String(s1), JsValue::String(s2)) => s1 == s2,
        (JsValue::Boolean(b1), JsValue::Boolean(b2)) => b1 == b2,
        (JsValue::Null, JsValue::Null) | (JsValue::Undefined, JsValue::Undefined) => true,
        (v1, v2) => same_ref(v1, v2),
    }
}

/// SameValueZero (usado por includes, Map e Set).
fn same_value_zero(a: &JsVar, b: &JsVar) -> bool {
    if let (JsValue::Number(x), JsValue::Number(y)) = (&*a.borrow(), &*b.borrow()) {
        if x.is_nan() && y.is_nan() {
            return true;
        }
    }
    strict_equals(a, b)
}

pub fn loose_equals(a: &JsVar, b: &JsVar) -> bool {
    let (x, y) = (a.borrow().clone(), b.borrow().clone());
    match (&x, &y) {
        (JsValue::Null | JsValue::Undefined, JsValue::Null | JsValue::Undefined) => true,
        (JsValue::Null | JsValue::Undefined, _) | (_, JsValue::Null | JsValue::Undefined) => false,
        (JsValue::Number(_), JsValue::String(_)) | (JsValue::String(_), JsValue::Number(_)) => to_number(a) == to_number(b),
        (JsValue::Boolean(_), _) => loose_equals(&new_num(to_number(a)), b),
        (_, JsValue::Boolean(_)) => loose_equals(a, &new_num(to_number(b))),
        (JsValue::Object(_) | JsValue::Array(_), JsValue::Number(_) | JsValue::String(_)) => loose_equals(&to_primitive(a, false), b),
        (JsValue::Number(_) | JsValue::String(_), JsValue::Object(_) | JsValue::Array(_)) => loose_equals(a, &to_primitive(b, false)),
        _ => strict_equals(a, b),
    }
}

pub fn strict_eq(a: &JsVar, b: &JsVar) -> JsVar { new_bool(strict_equals(a, b)) }
pub fn strict_neq(a: &JsVar, b: &JsVar) -> JsVar { new_bool(!strict_equals(a, b)) }
pub fn eq(a: &JsVar, b: &JsVar) -> JsVar { new_bool(loose_equals(a, b)) }
pub fn neq(a: &JsVar, b: &JsVar) -> JsVar { new_bool(!loose_equals(a, b)) }

/// `obj instanceof Classe`
pub fn instance_of(v: &JsVar, cls: &JsVar) -> JsVar {
    if !is_callable(cls) {
        throw_type_error("Right-hand side of 'instanceof' is not callable");
    }
    let proto = match &*get(cls, "prototype").borrow() {
        JsValue::Object(p) => p.clone(),
        _ => return new_bool(false),
    };
    let mut cur = match &*v.borrow() {
        JsValue::Object(o) => o.borrow().proto.clone(),
        _ => None,
    };
    while let Some(c) = cur {
        if Rc::ptr_eq(&c, &proto) {
            return new_bool(true);
        }
        cur = c.borrow().proto.clone();
    }
    // Arrays e funções não têm protótipo explícito neste runtime.
    let cname = match &*cls.borrow() { JsValue::Function(f) => f.name.clone(), _ => String::new() };
    let ok = match &*v.borrow() {
        JsValue::Array(_) => cname == "Array" || cname == "Object",
        JsValue::Function(_) => cname == "Function" || cname == "Object",
        JsValue::Object(_) => cname == "Object",
        _ => false,
    };
    new_bool(ok)
}

/// `"chave" in obj`
pub fn in_op(key: &JsVar, obj: &JsVar) -> JsVar {
    let k = to_str(key);
    let r = match &*obj.borrow() {
        JsValue::Object(o) => obj_lookup(o, &k).is_some(),
        JsValue::Array(a) => k == "length" || array_index(&k).map(|i| (i as usize) < a.borrow().len()).unwrap_or(false),
        JsValue::Function(f) => f.props.borrow().iter().any(|(n, _)| *n == k),
        _ => {
            drop(k);
            throw_type_error("Cannot use 'in' operator to search for a key in a primitive")
        }
    };
    new_bool(r)
}

/// `x++`, `++x`, `x--`, `--x` em variáveis.
pub fn update_var(var: &JsVar, delta: f64, prefix: bool) -> JsVar {
    let old = to_number(var);
    *var.borrow_mut() = JsValue::Number(old + delta);
    new_num(if prefix { old + delta } else { old })
}
/// `obj.prop++` e semelhantes.
pub fn update_prop(obj: &JsVar, key: &JsVar, delta: f64, prefix: bool) -> JsVar {
    let old = to_number(&get_key(obj, key));
    set_key(obj, key, &new_num(old + delta));
    new_num(if prefix { old + delta } else { old })
}

// =====================================================================
// Acesso a propriedades
// =====================================================================

pub fn obj_lookup(o: &ObjRef, key: &str) -> Option<JsVar> {
    let mut cur = Some(o.clone());
    while let Some(c) = cur {
        if let Some(v) = c.borrow().get_own(key) {
            return Some(v);
        }
        cur = c.borrow().proto.clone();
    }
    None
}

fn func_prop(f: &Rc<JsFunction>, key: &str) -> Option<JsVar> {
    if let Some(v) = f.props.borrow().iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()) {
        return Some(v);
    }
    match key {
        "name" => return Some(new_str(&f.name)),
        "prototype" if matches!(f.kind, FnKind::Normal | FnKind::Class) => {
            let proto = obj_from(JsObject::plain());
            f.props.borrow_mut().push(("prototype".to_string(), proto.clone()));
            return Some(proto);
        }
        _ => {}
    }
    // Membros static são herdados pela subclasse.
    if let Some(p) = &f.parent {
        if let JsValue::Function(pf) = &*p.borrow() {
            if key != "prototype" && key != "name" {
                return func_prop(pf, key);
            }
        }
    }
    None
}

/// Strings JS são sequências de unidades UTF-16: `length`, índices,
/// `slice`, `indexOf` etc. contam unidades (um emoji ocupa duas).
fn str_units(s: &str) -> Vec<u16> { s.encode_utf16().collect() }
/// Volta de unidades UTF-16 para String. Uma metade de par substituto
/// isolada (ex.: "😀"[0]) vira U+FFFD, que é o que o Node escreve na saída.
fn units_str(u: &[u16]) -> String { String::from_utf16_lossy(u) }
fn str_len(s: &str) -> usize { s.encode_utf16().count() }

const ARRAY_METHODS: &[&str] = &["push", "pop", "shift", "unshift", "slice", "splice", "concat", "join", "reverse", "indexOf", "lastIndexOf", "includes", "at", "fill", "forEach", "map", "filter", "find", "findIndex", "findLast", "findLastIndex", "some", "every", "reduce", "reduceRight", "sort", "flat", "flatMap", "keys", "values", "entries", "toString"];
const STRING_METHODS: &[&str] = &["toUpperCase", "toLowerCase", "trim", "trimStart", "trimEnd", "charAt", "charCodeAt", "codePointAt", "at", "indexOf", "lastIndexOf", "includes", "startsWith", "endsWith", "slice", "substring", "substr", "split", "replace", "replaceAll", "repeat", "padStart", "padEnd", "concat", "localeCompare", "toString", "valueOf"];
const NUMBER_METHODS: &[&str] = &["toFixed", "toString", "toPrecision", "valueOf", "toLocaleString"];
const OBJECT_METHODS: &[&str] = &["toString", "valueOf", "hasOwnProperty"];

/// Métodos embutidos lidos como valor (ex.: `typeof [].map`).
fn builtin_method_value(name: &str) -> JsVar {
    let n = name.to_string();
    native(name, move |this, args| call_method(&this, &n, args))
}

/// Leitura `obj.prop`. Retorna a célula da propriedade (ou uma nova célula).
pub fn get(obj: &JsVar, key: &str) -> JsVar {
    let r = get_raw(obj, key);
    if matches!(&*r.borrow(), JsValue::Undefined) {
        if key == "constructor" {
            // Valores sem classe própria: `({}).constructor === Object` etc.
            let ctor = match &*obj.borrow() {
                JsValue::Object(_) => Some("Object"),
                JsValue::Array(_) => Some("Array"),
                JsValue::String(_) => Some("String"),
                JsValue::Number(_) => Some("Number"),
                JsValue::Boolean(_) => Some("Boolean"),
                _ => None,
            };
            if let Some(name) = ctor {
                return global(name);
            }
        }
        let list: &[&str] = match &*obj.borrow() {
            JsValue::Array(_) => ARRAY_METHODS,
            JsValue::String(_) => STRING_METHODS,
            JsValue::Number(_) => NUMBER_METHODS,
            JsValue::Object(o) if obj_lookup(o, key).is_none() => OBJECT_METHODS,
            JsValue::Function(f) if func_prop(f, key).is_none() => &["call", "apply", "bind", "toString"],
            _ => &[],
        };
        if list.contains(&key) {
            return builtin_method_value(key);
        }
    }
    r
}

fn get_raw(obj: &JsVar, key: &str) -> JsVar {
    let val = obj.borrow().clone();
    match val {
        JsValue::Object(o) => {
            if let Internal::Map(m) = &o.borrow().internal {
                if key == "size" {
                    return new_num(m.len() as f64);
                }
            }
            if let Internal::Set(s) = &o.borrow().internal {
                if key == "size" {
                    return new_num(s.len() as f64);
                }
            }
            obj_lookup(&o, key).unwrap_or_else(new_undefined)
        }
        JsValue::Array(arr) => {
            if key == "length" {
                return new_num(arr.borrow().len() as f64);
            }
            if let Some(i) = array_index(key) {
                return arr.borrow().get(i as usize).cloned().unwrap_or_else(new_undefined);
            }
            new_undefined()
        }
        JsValue::String(s) => {
            if key == "length" {
                return new_num(str_len(&s) as f64);
            }
            if let Some(i) = array_index(key) {
                let units = str_units(&s);
                return match units.get(i as usize) { Some(_) => new_string(units_str(&units[i as usize..i as usize + 1])), None => new_undefined() };
            }
            new_undefined()
        }
        JsValue::Function(f) => func_prop(&f, key).unwrap_or_else(new_undefined),
        JsValue::Undefined | JsValue::Null => {
            let what = if matches!(val, JsValue::Null) { "null" } else { "undefined" };
            throw_type_error(&format!("Cannot read properties of {} (reading '{}')", what, key))
        }
        _ => new_undefined(),
    }
}

fn key_string(key: &JsVar) -> String { to_str(key) }

/// Leitura `obj[chave]`.
pub fn get_key(obj: &JsVar, key: &JsVar) -> JsVar {
    if let JsValue::Number(n) = &*key.borrow() {
        if *n >= 0.0 && n.fract() == 0.0 {
            if let JsValue::Array(arr) = &*obj.borrow() {
                return arr.borrow().get(*n as usize).cloned().unwrap_or_else(new_undefined);
            }
        }
    }
    get(obj, &key_string(key))
}

/// Escrita `obj.prop = valor`.
pub fn set(obj: &JsVar, key: &str, val: &JsVar) -> JsVar {
    let target = obj.borrow().clone();
    let v = copy(val);
    match target {
        JsValue::Object(o) => {
            o.borrow_mut().put(key, v);
        }
        JsValue::Array(arr) => {
            if key == "length" {
                let n = to_number(val);
                arr.borrow_mut().resize_with(n as usize, new_undefined);
            } else if let Some(i) = array_index(key) {
                let i = i as usize;
                let mut a = arr.borrow_mut();
                if i >= a.len() {
                    a.resize_with(i + 1, new_undefined);
                }
                a[i] = v;
            }
        }
        JsValue::Function(f) => {
            let mut props = f.props.borrow_mut();
            if let Some(slot) = props.iter_mut().find(|(k, _)| k == key) {
                slot.1 = v;
            } else {
                props.push((key.to_string(), v));
            }
        }
        JsValue::Undefined | JsValue::Null => {
            let what = if matches!(target, JsValue::Null) { "null" } else { "undefined" };
            throw_type_error(&format!("Cannot set properties of {} (setting '{}')", what, key))
        }
        _ => {}
    }
    copy(val)
}

/// Escrita `obj[chave] = valor`.
pub fn set_key(obj: &JsVar, key: &JsVar, val: &JsVar) -> JsVar { set(obj, &key_string(key), val) }

/// `delete obj.prop`
pub fn delete_key(obj: &JsVar, key: &JsVar) -> JsVar {
    let k = key_string(key);
    match &*obj.borrow() {
        JsValue::Object(o) => {
            o.borrow_mut().remove(&k);
        }
        JsValue::Array(arr) => {
            if let Some(i) = array_index(&k) {
                if let Some(slot) = arr.borrow_mut().get_mut(i as usize) {
                    *slot = new_undefined();
                }
            }
        }
        _ => {}
    }
    new_bool(true)
}

/// Chaves próprias enumeráveis (Object.keys / for...in).
pub fn own_keys(obj: &JsVar) -> Vec<String> {
    match &*obj.borrow() {
        JsValue::Object(o) => o.borrow().props.iter().map(|(k, _)| k.clone()).collect(),
        JsValue::Array(a) => (0..a.borrow().len()).map(|i| i.to_string()).collect(),
        JsValue::String(s) => (0..str_len(s)).map(|i| i.to_string()).collect(),
        JsValue::Function(f) => f.props.borrow().iter().filter(|(k, _)| k != "prototype").map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    }
}

/// Valores percorridos por `for...in` (inclui propriedades herdadas).
pub fn for_in_keys(obj: &JsVar) -> Vec<JsVar> {
    let mut keys = own_keys(obj);
    if let JsValue::Object(o) = &*obj.borrow() {
        let mut cur = o.borrow().proto.clone();
        while let Some(c) = cur {
            if c.borrow().class_name.is_none() {
                for (k, v) in c.borrow().props.iter() {
                    if !keys.contains(k) && !is_callable(v) {
                        keys.push(k.clone());
                    }
                }
            }
            cur = c.borrow().proto.clone();
        }
    }
    keys.iter().map(|k| new_str(k)).collect()
}

/// Valores percorridos por `for...of` e pelo operador spread `...`.
pub fn iter_values(v: &JsVar) -> Vec<JsVar> {
    let val = v.borrow().clone();
    match val {
        JsValue::Array(a) => a.borrow().clone(),
        JsValue::String(s) => s.chars().map(|c| new_string(c.to_string())).collect(),
        JsValue::Object(o) => {
            let internal = match &o.borrow().internal {
                Internal::Map(m) => Some(m.iter().map(|(k, v)| new_array(vec![k.clone(), v.clone()])).collect::<Vec<_>>()),
                Internal::Set(s) => Some(s.clone()),
                _ => None,
            };
            if let Some(items) = internal {
                return items;
            }
            if let Some(next) = obj_lookup(&o, "next") {
                let mut out = Vec::new();
                loop {
                    let r = call_this(&next, v.clone(), vec![]);
                    if is_truthy(&get(&r, "done")) {
                        break;
                    }
                    out.push(get(&r, "value"));
                }
                return out;
            }
            throw_type_error("object is not iterable")
        }
        _ => throw_type_error(&format!("{} is not iterable", to_str(v))),
    }
}

/// Iterador preguiçoso para `for...of` (necessário para generators infinitos).
pub enum JsIter {
    List(std::vec::IntoIter<JsVar>),
    Gen(JsVar, JsVar),
}
impl Iterator for JsIter {
    type Item = JsVar;
    fn next(&mut self) -> Option<JsVar> {
        match self {
            JsIter::List(it) => it.next(),
            JsIter::Gen(obj, next) => {
                let r = call_this(next, obj.clone(), vec![]);
                if is_truthy(&get(&r, "done")) { None } else { Some(get(&r, "value")) }
            }
        }
    }
}
pub fn iter(v: &JsVar) -> JsIter {
    if let JsValue::Object(o) = &*v.borrow() {
        let plain = matches!(o.borrow().internal, Internal::None | Internal::Generator(_));
        if plain {
            if let Some(next) = obj_lookup(o, "next") {
                return JsIter::Gen(v.clone(), next);
            }
            if let Internal::Generator(_) = o.borrow().internal {
                return JsIter::Gen(v.clone(), native("next", |this, args| generator_resume(&this, ResumeMsg::Next(new_undefined()))));
            }
        }
    }
    JsIter::List(iter_values(v).into_iter())
}

/// `[...a, ...b]` e `f(...args)`
pub fn spread_into(out: &mut Vec<JsVar>, v: &JsVar) {
    for item in iter(v) {
        out.push(item);
    }
}
pub fn array_of(items: Vec<JsVar>) -> JsVar { new_array(items) }

/// `{ ...obj }`
pub fn object_spread(target: &JsVar, src: &JsVar) {
    for k in own_keys(src) {
        let v = get(src, &k);
        set(target, &k, &v);
    }
}

/// `const { a, b, ...resto } = obj`: cria um objeto sem as chaves usadas.
pub fn object_rest(src: &JsVar, used: &[&str]) -> JsVar {
    let out = new_object(vec![]);
    for k in own_keys(src) {
        if !used.contains(&k.as_str()) {
            set(&out, &k, &get(src, &k));
        }
    }
    out
}

/// `const [a, b, ...resto] = lista`: elementos a partir de `from`.
pub fn array_rest(list: &[JsVar], from: usize) -> JsVar { new_array(list.iter().skip(from).cloned().collect()) }
pub fn list_get(list: &[JsVar], i: usize) -> JsVar { list.get(i).cloned().unwrap_or_else(new_undefined) }

// =====================================================================
// Funções, métodos e classes
// =====================================================================

/// Profundidade máxima de chamadas JS aninhadas (o Node para por volta de
/// 10 mil chamadas). Sem esse limite uma recursão infinita estouraria a
/// pilha da thread e o programa abortaria sem que o JS pudesse capturar.
const MAX_CALL_DEPTH: usize = 10_000;

thread_local! {
    static CALL_DEPTH: Cell<usize> = const { Cell::new(0) };
}

/// Conta uma chamada em andamento; o contador volta ao valor anterior quando
/// a chamada termina, inclusive se ela lançar uma exceção (unwind).
struct CallGuard;
impl CallGuard {
    fn enter() -> CallGuard {
        let depth = CALL_DEPTH.with(|d| {
            let n = d.get() + 1;
            d.set(n);
            n
        });
        let guard = CallGuard;
        // Lança só ao cruzar o limite: criar o RangeError também chama o
        // construtor da classe de erro (profundidade MAX + 2), que precisa
        // poder executar, senão a criação do erro lançaria outro erro.
        if depth == MAX_CALL_DEPTH + 1 {
            throw_error("RangeError", "Maximum call stack size exceeded");
        }
        guard
    }
}
impl Drop for CallGuard {
    fn drop(&mut self) {
        CALL_DEPTH.with(|d| d.set(d.get().saturating_sub(1)));
    }
}

pub fn call(f: &JsVar, args: Vec<JsVar>) -> JsVar { call_this(f, new_undefined(), args) }

pub fn call_this(f: &JsVar, this: JsVar, args: Vec<JsVar>) -> JsVar {
    let func = match &*f.borrow() {
        JsValue::Function(func) => func.clone(),
        _ => {
            let desc = inspect(f);
            throw_type_error(&format!("{} is not a function", desc))
        }
    };
    if func.kind == FnKind::Class {
        throw_type_error(&format!("Class constructor {} cannot be invoked without 'new'", func.name));
    }
    let _guard = CallGuard::enter();
    (func.code)(this, args)
}

/// Chama `obj.metodo(args)` (métodos do usuário ou embutidos).
pub fn call_method(obj: &JsVar, name: &str, args: Vec<JsVar>) -> JsVar {
    let val = obj.borrow().clone();
    match &val {
        JsValue::Array(arr) if array_index(name).is_some() => return call_this(&get(obj, name), obj.clone(), args),
        JsValue::Array(arr) => return array_method(obj, arr, name, args),
        JsValue::String(s) => return string_method(s, name, args),
        JsValue::Number(n) => return number_method(*n, name, args),
        JsValue::Boolean(_) if name == "toString" => return new_string(to_str(obj)),
        JsValue::Object(o) => {
            if let Some(f) = obj_lookup(o, name) {
                return call_this(&f, obj.clone(), args);
            }
            if let Some(r) = object_builtin_method(obj, o, name, &args) {
                return r;
            }
        }
        JsValue::Function(f) => {
            if let Some(m) = func_prop(f, name) {
                return call_this(&m, obj.clone(), args);
            }
            match name {
                "call" => {
                    let this = args.first().cloned().unwrap_or_else(new_undefined);
                    return call_this(obj, this, args.iter().skip(1).cloned().collect());
                }
                "apply" => {
                    let this = args.first().cloned().unwrap_or_else(new_undefined);
                    let list = args.get(1).map(iter_values).unwrap_or_default();
                    return call_this(obj, this, list);
                }
                "bind" => {
                    let target = obj.clone();
                    let this = args.first().cloned().unwrap_or_else(new_undefined);
                    let bound: Vec<JsVar> = args.iter().skip(1).cloned().collect();
                    return native(&format!("bound {}", f.name), move |_t, more| {
                        let mut all = bound.clone();
                        all.extend(more);
                        call_this(&target, this.clone(), all)
                    });
                }
                "toString" => return new_string(to_str(obj)),
                _ => {}
            }
        }
        JsValue::Undefined | JsValue::Null => {
            let what = if matches!(val, JsValue::Null) { "null" } else { "undefined" };
            throw_type_error(&format!("Cannot read properties of {} (reading '{}')", what, name))
        }
        _ => {}
    }
    if name == "toString" {
        return new_string(to_str(obj));
    }
    throw_type_error(&format!("{}.{} is not a function", short_desc(obj), name))
}

fn short_desc(v: &JsVar) -> String {
    match &*v.borrow() {
        JsValue::Object(o) => o.borrow().class_name.clone().unwrap_or_else(|| "object".to_string()),
        JsValue::Array(_) => "array".to_string(),
        JsValue::Function(f) => f.name.clone(),
        _ => typeof_str(v).to_string(),
    }
}

/// `obj[chave](args)`
pub fn call_method_key(obj: &JsVar, key: &JsVar, args: Vec<JsVar>) -> JsVar { call_method(obj, &key_string(key), args) }

/// Cria uma classe. `ctor` é o corpo do `constructor` (se houver).
pub fn new_class<F: Fn(JsVar, Vec<JsVar>) -> JsVar + 'static>(name: &str, parent: Option<&JsVar>, ctor: Option<F>) -> JsVar {
    let parent_proto = match parent {
        Some(p) => {
            if !is_callable(p) && !is_nullish(p) {
                throw_type_error(&format!("Class extends value {} is not a constructor or null", inspect(p)));
            }
            match &*get(p, "prototype").borrow() {
                JsValue::Object(o) => Some(o.clone()),
                _ => None,
            }
        }
        None => None,
    };
    let mut proto = JsObject::plain();
    proto.proto = parent_proto;
    proto.class_name = Some(name.to_string());
    let proto = obj_from(proto);
    let default_ctor = ctor.is_none();
    let code: Box<NativeCode> = match ctor {
        Some(f) => Box::new(f),
        None => Box::new(|this: JsVar, _args: Vec<JsVar>| new_undefined()),
    };
    let f = JsFunction {
        name: name.to_string(),
        kind: FnKind::Class,
        code,
        props: RefCell::new(vec![("prototype".to_string(), proto.clone())]),
        parent: parent.map(copy),
        default_ctor,
    };
    let cls = wrap(JsValue::Function(Rc::new(f)));
    if let JsValue::Object(p) = &*proto.borrow() {
        p.borrow_mut().put("constructor", cls.clone());
    }
    cls
}

/// Adiciona um método (ou método `static`) a uma classe.
pub fn define_method(cls: &JsVar, name: &str, method: JsVar, is_static: bool) {
    if is_static {
        set(cls, name, &method);
    } else {
        let proto = get(cls, "prototype");
        set(&proto, name, &method);
    }
}

fn construct_into(cls: &JsVar, this: &JsVar, args: Vec<JsVar>) -> JsVar {
    let f = match &*cls.borrow() {
        JsValue::Function(f) => f.clone(),
        _ => throw_type_error(&format!("{} is not a constructor", inspect(cls))),
    };
    if f.kind == FnKind::Class && f.default_ctor {
        if let Some(p) = &f.parent {
            return construct_into(p, this, args);
        }
        return new_undefined();
    }
    let _guard = CallGuard::enter();
    (f.code)(this.clone(), args)
}

/// `new Classe(args)`
pub fn construct(cls: &JsVar, args: Vec<JsVar>) -> JsVar {
    let f = match &*cls.borrow() {
        JsValue::Function(f) => f.clone(),
        _ => throw_type_error(&format!("{} is not a constructor", inspect(cls))),
    };
    if matches!(f.kind, FnKind::Arrow | FnKind::Method | FnKind::Generator | FnKind::Async) {
        throw_type_error(&format!("{} is not a constructor", f.name));
    }
    let proto = match &*get(cls, "prototype").borrow() {
        JsValue::Object(o) => Some(o.clone()),
        _ => None,
    };
    let mut o = JsObject::plain();
    o.proto = proto;
    o.class_name = Some(f.name.clone());
    if inherits_error(&f) {
        o.internal = Internal::Error;
    }
    let this = obj_from(o);
    let r = construct_into(cls, &this, args);
    if matches!(&*r.borrow(), JsValue::Object(_) | JsValue::Array(_) | JsValue::Function(_)) {
        return r;
    }
    this
}

fn inherits_error(f: &Rc<JsFunction>) -> bool {
    if f.name.ends_with("Error") && f.kind == FnKind::Normal && f.parent.is_none() {
        return builtin_error_names().contains(&f.name.as_str());
    }
    match &f.parent {
        Some(p) => match &*p.borrow() {
            JsValue::Function(pf) => inherits_error(pf),
            _ => false,
        },
        None => false,
    }
}

/// `super(args)` dentro do construtor de uma subclasse.
pub fn super_call(parent: &JsVar, this: &JsVar, args: Vec<JsVar>) -> JsVar {
    construct_into(parent, this, args);
    new_undefined()
}

/// `super.metodo(args)`
pub fn super_method(parent: &JsVar, this: &JsVar, name: &str, args: Vec<JsVar>) -> JsVar {
    let m = super_get(parent, name);
    call_this(&m, this.clone(), args)
}
/// `super.prop`
pub fn super_get(parent: &JsVar, name: &str) -> JsVar {
    let proto = get(parent, "prototype");
    get(&proto, name)
}

// =====================================================================
// Exceções (throw / try / catch / finally)
// =====================================================================

struct JsThrow;

thread_local! {
    static THROWN: RefCell<Option<JsVar>> = const { RefCell::new(None) };
}

/// `throw valor`
pub fn throw(v: &JsVar) -> ! {
    let v = copy(v);
    THROWN.with(|t| *t.borrow_mut() = Some(v));
    panic::panic_any(JsThrow)
}

pub fn throw_error(kind: &str, msg: &str) -> ! {
    let cls = global(kind);
    let e = construct(&cls, vec![new_str(msg)]);
    throw(&e)
}
pub fn throw_type_error(msg: &str) -> ! { throw_error("TypeError", msg) }

fn catch_payload(payload: Box<dyn Any + Send>) -> JsVar {
    if payload.is::<JsThrow>() {
        if let Some(v) = THROWN.with(|t| t.borrow_mut().take()) {
            return v;
        }
    }
    if let Some(GeneratorReturn) = payload.downcast_ref::<GeneratorReturn>() {
        panic::resume_unwind(payload);
    }
    // Erro interno do Rust (ex.: estouro de pilha não chega aqui): repassa.
    let msg = if let Some(s) = payload.downcast_ref::<&str>() {
        s.to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "erro interno".to_string()
    };
    construct(&global("Error"), vec![new_string(format!("Erro interno do runtime: {}", msg))])
}

/// Executa o bloco `try`. `Err(valor)` quando uma exceção foi lançada.
pub fn try_block<F: FnOnce() -> Flow>(f: F) -> Result<Flow, JsVar> {
    match panic::catch_unwind(AssertUnwindSafe(f)) {
        Ok(flow) => Ok(flow),
        Err(payload) => Err(catch_payload(payload)),
    }
}

fn install_panic_hook() {
    let default = panic::take_hook();
    panic::set_hook(Box::new(move |info| {
        let p = info.payload();
        if p.is::<JsThrow>() || p.is::<GeneratorReturn>() {
            return;
        }
        default(info);
    }));
}

// =====================================================================
// Entrada e saída
// =====================================================================

fn write_out(s: &str) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{}", s);
}

fn format_log(args: &[&JsVar]) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut start = 0;
    if let Some(first) = args.first() {
        if let JsValue::String(fmt) = &*first.borrow() {
            if fmt.contains('%') && args.len() > 1 {
                let mut out = String::new();
                let mut idx = 1;
                let chars: Vec<char> = fmt.chars().collect();
                let mut i = 0;
                while i < chars.len() {
                    if chars[i] == '%' && i + 1 < chars.len() {
                        let c = chars[i + 1];
                        if c == '%' {
                            out.push('%');
                            i += 2;
                            continue;
                        }
                        if "sdifoOj".contains(c) && idx < args.len() {
                            let a = args[idx];
                            idx += 1;
                            out.push_str(&match c {
                                's' => match &*a.borrow() {
                                    JsValue::String(s) => s.clone(),
                                    JsValue::Object(_) | JsValue::Array(_) => inspect(a),
                                    _ => to_str(a),
                                },
                                'd' | 'i' => {
                                    let n = to_number(a);
                                    number_to_string(if c == 'i' { n.trunc() } else { n })
                                }
                                'f' => number_to_string(to_number(a)),
                                _ => inspect(a),
                            });
                            i += 2;
                            continue;
                        }
                    }
                    out.push(chars[i]);
                    i += 1;
                }
                parts.push(out);
                start = idx;
            }
        }
    }
    for a in &args[start..] {
        match &*a.borrow() {
            JsValue::String(s) => parts.push(s.clone()),
            _ => parts.push(inspect(a)),
        }
    }
    parts.join(" ")
}

/// `console.log(...)`
pub fn log(args: &[&JsVar]) -> JsVar {
    write_out(&format_log(args));
    new_undefined()
}
/// `console.error(...)` (escreve na saída de erro)
pub fn log_error(args: &[&JsVar]) -> JsVar {
    let _ = io::stdout().flush();
    eprintln!("{}", format_log(args));
    new_undefined()
}

/// `prompt(mensagem)`: lê uma linha da entrada padrão.
pub fn prompt(args: &[&JsVar]) -> JsVar {
    if let Some(msg) = args.first() {
        print!("{}", to_str(msg));
        let _ = io::stdout().flush();
    }
    let mut buffer = String::new();
    match io::stdin().lock().read_line(&mut buffer) {
        Ok(0) => new_null(),
        Ok(_) => new_string(buffer.trim_end_matches(['\n', '\r']).to_string()),
        Err(_) => new_null(),
    }
}

/// Mantém a janela aberta quando o programa é executado com um clique
/// (somente se a entrada padrão for um terminal).
pub fn pause() {
    if !io::stdin().is_terminal() || std::env::var("TRANSPILADOR_SEM_PAUSA").is_ok() {
        return;
    }
    println!();
    print!("Pressione Enter para sair...");
    let _ = io::stdout().flush();
    let mut buffer = String::new();
    let _ = io::stdin().read_line(&mut buffer);
}

// =====================================================================
// console.log: formatação igual ao util.inspect do Node.js
// =====================================================================

struct InspectCtx {
    indentation: usize,
    current_depth: usize,
    seen: Vec<usize>,
}

const BREAK_LENGTH: usize = 80;
const MAX_DEPTH: usize = 2;

pub fn inspect(v: &JsVar) -> String {
    let mut ctx = InspectCtx { indentation: 0, current_depth: 0, seen: Vec::new() };
    format_value(&mut ctx, v, 0, false)
}

fn quote_js_string(s: &str) -> String {
    let quote = if !s.contains('\'') {
        '\''
    } else if !s.contains('"') {
        '"'
    } else if !s.contains('`') && !s.contains("${") {
        '`'
    } else {
        '\''
    };
    let mut out = String::new();
    out.push(quote);
    for c in s.chars() {
        match c {
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\u{b}' => out.push_str("\\v"),
            '\\' => out.push_str("\\\\"),
            c if c == quote => {
                out.push('\\');
                out.push(c);
            }
            c if (c as u32) < 0x20 || ((c as u32) > 0x7e && (c as u32) < 0xa0) => out.push_str(&format!("\\x{:02X}", c as u32)),
            c => out.push(c),
        }
    }
    out.push(quote);
    out
}

fn format_key(k: &str) -> String {
    let mut chars = k.chars();
    let ok = match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => chars.all(|c| c.is_ascii_alphanumeric() || c == '_'),
        _ => false,
    };
    if ok { k.to_string() } else { quote_js_string(k) }
}

fn format_number_inspect(n: f64) -> String {
    if n == 0.0 && n.is_sign_negative() { "-0".to_string() } else { number_to_string(n) }
}

fn func_base(f: &JsFunction) -> String {
    match f.kind {
        FnKind::Class => {
            let mut s = format!("[class {}", if f.name.is_empty() { "(anonymous)" } else { &f.name });
            if let Some(p) = &f.parent {
                if let JsValue::Function(pf) = &*p.borrow() {
                    s.push_str(&format!(" extends {}", pf.name));
                }
            }
            s.push(']');
            s
        }
        _ => {
            let prefix = match f.kind {
                FnKind::Generator => "GeneratorFunction",
                FnKind::Async => "AsyncFunction",
                _ => "Function",
            };
            if f.name.is_empty() { format!("[{} (anonymous)]", prefix) } else { format!("[{}: {}]", prefix, f.name) }
        }
    }
}

fn format_value(ctx: &mut InspectCtx, v: &JsVar, recurse_times: usize, nested: bool) -> String {
    let val = v.borrow().clone();
    match &val {
        JsValue::Undefined => "undefined".to_string(),
        JsValue::Null => "null".to_string(),
        JsValue::Boolean(b) => b.to_string(),
        JsValue::Number(n) => format_number_inspect(*n),
        JsValue::String(s) => quote_js_string(s),
        JsValue::Function(f) => {
            let base = func_base(f);
            let keys: Vec<(String, JsVar)> = f.props.borrow().iter().filter(|(k, _)| k != "prototype").cloned().collect();
            if keys.is_empty() {
                return base;
            }
            format_object_like(ctx, v, recurse_times, base, keys, false, "Function")
        }
        JsValue::Array(arr) => {
            let items: Vec<JsVar> = arr.borrow().clone();
            let id = Rc::as_ptr(arr) as *const () as usize;
            if ctx.seen.contains(&id) {
                return "[Circular *1]".to_string();
            }
            if recurse_times > MAX_DEPTH {
                return "[Array]".to_string();
            }
            if items.is_empty() {
                return "[]".to_string();
            }
            ctx.seen.push(id);
            ctx.current_depth = recurse_times + 1;
            let mut output = Vec::new();
            let shown = items.len().min(100);
            for item in items.iter().take(shown) {
                ctx.indentation += 2;
                output.push(format_value(ctx, item, recurse_times + 1, true));
                ctx.indentation -= 2;
            }
            if items.len() > shown {
                let rest = items.len() - shown;
                output.push(format!("... {} more item{}", rest, if rest > 1 { "s" } else { "" }));
            }
            ctx.seen.pop();
            let all_numbers = items.iter().all(|x| matches!(&*x.borrow(), JsValue::Number(_)));
            reduce_to_single_string(ctx, output, "", ("[", "]"), true, recurse_times + 1, all_numbers, items.len() > shown)
        }
        JsValue::Object(o) => {
            let id = Rc::as_ptr(o) as *const () as usize;
            if ctx.seen.contains(&id) {
                return "[Circular *1]".to_string();
            }
            let (class_name, props, is_error) = {
                let b = o.borrow();
                (b.class_name.clone(), b.props.clone(), matches!(b.internal, Internal::Error) || is_error_obj(o))
            };
            if is_error {
                let s = to_str(v);
                let stack = format!("{}\n    at <anonymous>", s);
                return if nested { format!("[{}]", s) } else { stack };
            }
            // Promise, Map, Set
            let special = {
                let b = o.borrow();
                match &b.internal {
                    Internal::Promise(p) => Some(("Promise".to_string(), match &p.borrow().state {
                        PState::Pending => vec!["<pending>".to_string()],
                        PState::Fulfilled(x) => vec![format_value(ctx, x, recurse_times + 1, true)],
                        PState::Rejected(x) => vec![format!("<rejected> {}", format_value(ctx, x, recurse_times + 1, true))],
                    })),
                    _ => None,
                }
            };
            if let Some((name, out)) = special {
                return reduce_to_single_string(ctx, out, "", (&format!("{} {{", name), "}"), false, recurse_times + 1, false, false);
            }
            let map_set = {
                let b = o.borrow();
                match &b.internal {
                    Internal::Map(m) => Some((true, m.clone().into_iter().flat_map(|(k, v)| vec![k, v]).collect::<Vec<_>>())),
                    Internal::Set(s) => Some((false, s.clone())),
                    _ => None,
                }
            };
            if let Some((is_map, items)) = map_set {
                let n = if is_map { items.len() / 2 } else { items.len() };
                let name = format!("{}({})", if is_map { "Map" } else { "Set" }, n);
                if n == 0 {
                    return format!("{} {{}}", name);
                }
                if recurse_times > MAX_DEPTH {
                    return format!("[{}]", if is_map { "Map" } else { "Set" });
                }
                ctx.seen.push(id);
                ctx.current_depth = recurse_times + 1;
                let mut out = Vec::new();
                ctx.indentation += 2;
                if is_map {
                    for pair in items.chunks(2) {
                        let k = format_value(ctx, &pair[0], recurse_times + 1, true);
                        let v = format_value(ctx, &pair[1], recurse_times + 1, true);
                        out.push(format!("{} => {}", k, v));
                    }
                } else {
                    for it in &items {
                        out.push(format_value(ctx, it, recurse_times + 1, true));
                    }
                }
                ctx.indentation -= 2;
                ctx.seen.pop();
                return reduce_to_single_string(ctx, out, "", (&format!("{} {{", name), "}"), !is_map, recurse_times + 1, false, false);
            }
            let prefix = match &class_name {
                Some(c) if c != "Object" => format!("{} ", c),
                _ => String::new(),
            };
            if props.is_empty() {
                return format!("{}{{}}", prefix);
            }
            if recurse_times > MAX_DEPTH {
                return format!("[{}]", class_name.unwrap_or_else(|| "Object".to_string()));
            }
            ctx.seen.push(id);
            let r = format_object_like(ctx, v, recurse_times, String::new(), props, true, &prefix);
            ctx.seen.pop();
            r
        }
    }
}

fn format_object_like(ctx: &mut InspectCtx, v: &JsVar, recurse_times: usize, base: String, props: Vec<(String, JsVar)>, _obj: bool, prefix: &str) -> String {
    if recurse_times > MAX_DEPTH && !base.is_empty() {
        return base;
    }
    ctx.current_depth = recurse_times + 1;
    let mut output = Vec::new();
    for (k, val) in props.iter() {
        ctx.indentation += 2;
        let s = format_value(ctx, val, recurse_times + 1, true);
        ctx.indentation -= 2;
        output.push(format!("{}: {}", format_key(k), s));
    }
    let open = if base.is_empty() { format!("{}{{", prefix) } else { "{".to_string() };
    reduce_to_single_string(ctx, output, &base, (&open, "}"), false, recurse_times + 1, false, false)
}

fn is_below_break_length(ctx: &InspectCtx, output: &[String], start: usize, base: &str) -> bool {
    let mut total = output.len() + start;
    if total + output.len() > BREAK_LENGTH {
        return false;
    }
    for o in output {
        total += o.chars().count();
        if total > BREAK_LENGTH {
            return false;
        }
    }
    base.is_empty() || !base.contains('\n')
}

#[allow(clippy::too_many_arguments)]
fn reduce_to_single_string(ctx: &mut InspectCtx, mut output: Vec<String>, base: &str, braces: (&str, &str), is_array: bool, recurse_times: usize, all_numbers: bool, has_more: bool) -> String {
    let entries = output.len();
    if is_array && entries > 6 {
        output = group_array_elements(ctx, output, all_numbers, has_more);
    }
    if ctx.current_depth - recurse_times < 3 && entries == output.len() {
        let start = output.len() + ctx.indentation + braces.0.chars().count() + base.chars().count() + 10;
        if is_below_break_length(ctx, &output, start, base) {
            let joined = output.join(", ");
            if !joined.contains('\n') {
                let b = if base.is_empty() { String::new() } else { format!("{} ", base) };
                return format!("{}{} {} {}", b, braces.0, joined, braces.1);
            }
        }
    }
    let ind = format!("\n{}", " ".repeat(ctx.indentation));
    let b = if base.is_empty() { String::new() } else { format!("{} ", base) };
    format!("{}{}{}  {}{}{}", b, braces.0, ind, output.join(&format!(",{}  ", ind)), ind, braces.1)
}

fn group_array_elements(ctx: &InspectCtx, output: Vec<String>, all_numbers: bool, has_more: bool) -> Vec<String> {
    let mut total_length = 0usize;
    let mut max_length = 0usize;
    let output_length = if has_more { output.len() - 1 } else { output.len() };
    let separator_space = 2;
    let mut data_len = Vec::with_capacity(output_length);
    for o in output.iter().take(output_length) {
        let len = o.chars().count();
        data_len.push(len);
        total_length += len + separator_space;
        if max_length < len {
            max_length = len;
        }
    }
    let actual_max = max_length + separator_space;
    if actual_max * 3 + ctx.indentation < BREAK_LENGTH && (total_length as f64 / actual_max as f64 > 5.0 || max_length <= 6) {
        let approx_char_heights = 2.5;
        let average_bias = (actual_max as f64 - total_length as f64 / output.len() as f64).sqrt();
        let biased_max = (actual_max as f64 - 3.0 - average_bias).max(1.0);
        let columns = ((approx_char_heights * biased_max * output_length as f64).sqrt() / biased_max)
            .round()
            .min(((BREAK_LENGTH - ctx.indentation) / actual_max) as f64)
            .min(3.0 * 4.0)
            .min(15.0) as usize;
        if columns <= 1 {
            return output;
        }
        let mut tmp = Vec::new();
        let mut max_line_length = Vec::new();
        for i in 0..columns {
            let mut line_max = 0;
            let mut j = i;
            while j < output_length {
                if data_len[j] > line_max {
                    line_max = data_len[j];
                }
                j += columns;
            }
            max_line_length.push(line_max + separator_space);
        }
        let mut i = 0;
        while i < output_length {
            let max = (i + columns).min(output_length);
            let mut s = String::new();
            let mut j = i;
            while j < max - 1 {
                let cell = format!("{}, ", output[j]);
                let pad = max_line_length[j - i];
                s.push_str(&pad_cell(&cell, pad, all_numbers));
                j += 1;
            }
            if all_numbers {
                let pad = max_line_length[j - i] - separator_space;
                s.push_str(&pad_cell(&output[j], pad, true));
            } else {
                s.push_str(&output[j]);
            }
            tmp.push(s);
            i += columns;
        }
        if has_more {
            tmp.push(output[output_length].clone());
        }
        return tmp;
    }
    output
}

fn pad_cell(s: &str, width: usize, start: bool) -> String {
    let len = s.chars().count();
    if len >= width {
        return s.to_string();
    }
    let pad = " ".repeat(width - len);
    if start { format!("{}{}", pad, s) } else { format!("{}{}", s, pad) }
}

// =====================================================================
// Métodos embutidos: Array
// =====================================================================

fn arg_or_undef(args: &[JsVar], i: usize) -> JsVar { args.get(i).cloned().unwrap_or_else(new_undefined) }

fn rel_index(v: Option<&JsVar>, len: usize, default: i64) -> usize {
    let n = match v {
        Some(x) if !is_nullish(x) || matches!(&*x.borrow(), JsValue::Null) => {
            let f = to_number(x);
            if f.is_nan() { 0 } else if f.is_infinite() { if f > 0.0 { len as i64 } else { -(len as i64) } } else { f.trunc() as i64 }
        }
        _ => default,
    };
    if n < 0 { (len as i64 + n).max(0) as usize } else { (n as usize).min(len) }
}

fn default_compare(a: &JsVar, b: &JsVar) -> std::cmp::Ordering {
    let (ua, ub) = (matches!(&*a.borrow(), JsValue::Undefined), matches!(&*b.borrow(), JsValue::Undefined));
    match (ua, ub) {
        (true, true) => std::cmp::Ordering::Equal,
        (true, false) => std::cmp::Ordering::Greater,
        (false, true) => std::cmp::Ordering::Less,
        _ => {
            let x: Vec<u16> = to_str(a).encode_utf16().collect();
            let y: Vec<u16> = to_str(b).encode_utf16().collect();
            x.cmp(&y)
        }
    }
}

/// Merge sort estável (o comparador do usuário pode ser inconsistente).
fn merge_sort(items: Vec<JsVar>, cmp: &dyn Fn(&JsVar, &JsVar) -> std::cmp::Ordering) -> Vec<JsVar> {
    if items.len() <= 1 {
        return items;
    }
    let mut left = items;
    let right = left.split_off(left.len() / 2);
    let left = merge_sort(left, cmp);
    let right = merge_sort(right, cmp);
    let mut out = Vec::with_capacity(left.len() + right.len());
    let (mut i, mut j) = (0, 0);
    while i < left.len() && j < right.len() {
        if cmp(&right[j], &left[i]) == std::cmp::Ordering::Less {
            out.push(right[j].clone());
            j += 1;
        } else {
            out.push(left[i].clone());
            i += 1;
        }
    }
    out.extend_from_slice(&left[i..]);
    out.extend_from_slice(&right[j..]);
    out
}

fn flatten_into(out: &mut Vec<JsVar>, items: &[JsVar], depth: f64) {
    for it in items {
        let inner = match &*it.borrow() {
            JsValue::Array(a) if depth >= 1.0 => Some(a.borrow().clone()),
            _ => None,
        };
        match inner {
            Some(list) => flatten_into(out, &list, depth - 1.0),
            None => out.push(it.clone()),
        }
    }
}

fn array_method(obj: &JsVar, arr: &Rc<RefCell<Vec<JsVar>>>, name: &str, args: Vec<JsVar>) -> JsVar {
    let snapshot = || arr.borrow().clone();
    let cb = || {
        let f = arg_or_undef(&args, 0);
        if !is_callable(&f) {
            throw_type_error(&format!("{} is not a function", inspect(&f)));
        }
        f
    };
    match name {
        "push" => {
            let mut a = arr.borrow_mut();
            for v in &args {
                a.push(copy(v));
            }
            new_num(a.len() as f64)
        }
        "pop" => arr.borrow_mut().pop().unwrap_or_else(new_undefined),
        "shift" => {
            let mut a = arr.borrow_mut();
            if a.is_empty() { new_undefined() } else { a.remove(0) }
        }
        "unshift" => {
            let mut a = arr.borrow_mut();
            for (i, v) in args.iter().enumerate() {
                a.insert(i, copy(v));
            }
            new_num(a.len() as f64)
        }
        "slice" => {
            let items = snapshot();
            let len = items.len();
            let start = rel_index(args.first(), len, 0);
            let end = rel_index(args.get(1), len, len as i64);
            new_array(if start < end { items[start..end].to_vec() } else { vec![] })
        }
        "splice" => {
            let len = arr.borrow().len();
            let start = rel_index(args.first(), len, 0);
            let count = if args.len() < 2 { len - start } else { (to_int(&args[1]).max(0) as usize).min(len - start) };
            let inserted: Vec<JsVar> = args.iter().skip(2).map(copy).collect();
            let removed: Vec<JsVar> = arr.borrow_mut().splice(start..start + count, inserted).collect();
            new_array(removed)
        }
        "concat" => {
            let mut items = snapshot();
            for v in &args {
                match &*v.borrow() {
                    JsValue::Array(other) => items.extend(other.borrow().iter().cloned()),
                    _ => items.push(v.clone()),
                }
            }
            new_array(items)
        }
        "join" => {
            let sep = match args.first() {
                Some(s) if !matches!(&*s.borrow(), JsValue::Undefined) => to_str(s),
                _ => ",".to_string(),
            };
            let items = snapshot();
            new_string(items.iter().map(|x| if is_nullish(x) { String::new() } else { to_str(x) }).collect::<Vec<_>>().join(&sep))
        }
        "toString" => new_string(to_str(obj)),
        "reverse" => {
            arr.borrow_mut().reverse();
            obj.clone()
        }
        "indexOf" | "lastIndexOf" | "includes" => {
            let target = arg_or_undef(&args, 0);
            let items = snapshot();
            let pos = if name == "lastIndexOf" {
                items.iter().rposition(|x| strict_equals(x, &target))
            } else if name == "includes" {
                items.iter().position(|x| same_value_zero(x, &target))
            } else {
                let from = rel_index(args.get(1), items.len(), 0);
                items.iter().skip(from).position(|x| strict_equals(x, &target)).map(|p| p + from)
            };
            if name == "includes" { new_bool(pos.is_some()) } else { new_num(pos.map(|p| p as f64).unwrap_or(-1.0)) }
        }
        "at" => {
            let items = snapshot();
            let n = to_int(&arg_or_undef(&args, 0));
            let i = if n < 0 { items.len() as i64 + n } else { n };
            if i < 0 { new_undefined() } else { items.get(i as usize).cloned().unwrap_or_else(new_undefined) }
        }
        "fill" => {
            let v = arg_or_undef(&args, 0);
            let len = arr.borrow().len();
            let start = rel_index(args.get(1), len, 0);
            let end = rel_index(args.get(2), len, len as i64);
            for i in start..end {
                arr.borrow_mut()[i] = copy(&v);
            }
            obj.clone()
        }
        "forEach" => {
            let f = cb();
            for (i, item) in snapshot().iter().enumerate() {
                call(&f, vec![item.clone(), new_num(i as f64), obj.clone()]);
            }
            new_undefined()
        }
        "map" => {
            let f = cb();
            let out = snapshot().iter().enumerate().map(|(i, item)| call(&f, vec![item.clone(), new_num(i as f64), obj.clone()])).collect();
            new_array(out)
        }
        "filter" => {
            let f = cb();
            let mut out = Vec::new();
            for (i, item) in snapshot().iter().enumerate() {
                if is_truthy(&call(&f, vec![item.clone(), new_num(i as f64), obj.clone()])) {
                    out.push(item.clone());
                }
            }
            new_array(out)
        }
        "find" | "findIndex" | "findLast" | "findLastIndex" => {
            let f = cb();
            let items = snapshot();
            let mut order: Vec<usize> = (0..items.len()).collect();
            if name.starts_with("findLast") {
                order.reverse();
            }
            for i in order {
                if is_truthy(&call(&f, vec![items[i].clone(), new_num(i as f64), obj.clone()])) {
                    return if name.ends_with("Index") { new_num(i as f64) } else { items[i].clone() };
                }
            }
            if name.ends_with("Index") { new_num(-1.0) } else { new_undefined() }
        }
        "some" | "every" => {
            let f = cb();
            for (i, item) in snapshot().iter().enumerate() {
                let r = is_truthy(&call(&f, vec![item.clone(), new_num(i as f64), obj.clone()]));
                if name == "some" && r {
                    return new_bool(true);
                }
                if name == "every" && !r {
                    return new_bool(false);
                }
            }
            new_bool(name == "every")
        }
        "reduce" | "reduceRight" => {
            let f = cb();
            let mut items: Vec<(usize, JsVar)> = snapshot().into_iter().enumerate().collect();
            if name == "reduceRight" {
                items.reverse();
            }
            let mut iter = items.into_iter();
            let mut acc = if args.len() >= 2 {
                args[1].clone()
            } else {
                match iter.next() {
                    Some((_, v)) => v,
                    None => throw_type_error("Reduce of empty array with no initial value"),
                }
            };
            for (i, item) in iter {
                acc = call(&f, vec![acc, item, new_num(i as f64), obj.clone()]);
            }
            acc
        }
        "sort" => {
            let items = snapshot();
            let sorted = match args.first() {
                Some(f) if is_callable(f) => {
                    let f = f.clone();
                    merge_sort(items, &|a, b| {
                        let r = to_number(&call(&f, vec![a.clone(), b.clone()]));
                        if r > 0.0 { std::cmp::Ordering::Greater } else if r < 0.0 { std::cmp::Ordering::Less } else { std::cmp::Ordering::Equal }
                    })
                }
                _ => merge_sort(items, &default_compare),
            };
            *arr.borrow_mut() = sorted;
            obj.clone()
        }
        "flat" => {
            let depth = match args.first() { Some(d) if !is_nullish(d) => to_number(d), _ => 1.0 };
            let mut out = Vec::new();
            flatten_into(&mut out, &snapshot(), depth);
            new_array(out)
        }
        "flatMap" => {
            let f = cb();
            let mapped: Vec<JsVar> = snapshot().iter().enumerate().map(|(i, item)| call(&f, vec![item.clone(), new_num(i as f64), obj.clone()])).collect();
            let mut out = Vec::new();
            flatten_into(&mut out, &mapped, 1.0);
            new_array(out)
        }
        "keys" => new_array((0..arr.borrow().len()).map(|i| new_num(i as f64)).collect()),
        "values" => new_array(snapshot()),
        "entries" => new_array(snapshot().into_iter().enumerate().map(|(i, v)| new_array(vec![new_num(i as f64), v])).collect()),
        _ => throw_type_error(&format!("array.{} is not a function", name)),
    }
}

// =====================================================================
// Métodos embutidos: String e Number
// =====================================================================

fn str_index_of(hay: &[u16], needle: &[u16], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from.min(hay.len()));
    }
    if needle.len() > hay.len() {
        return None;
    }
    (from..=hay.len() - needle.len()).find(|&i| hay[i..i + needle.len()] == *needle)
}

/// Última ocorrência de `needle` começando em uma posição <= `from`.
fn str_last_index_of(hay: &[u16], needle: &[u16], from: usize) -> Option<usize> {
    if needle.len() > hay.len() {
        return None;
    }
    let start = from.min(hay.len() - needle.len());
    (0..=start).rev().find(|&i| hay[i..i + needle.len()] == *needle)
}

fn pad_string(s: &str, target: usize, fill: &str, at_start: bool) -> String {
    let len = str_len(s);
    if target <= len || fill.is_empty() {
        return s.to_string();
    }
    let need = target - len;
    let padding: Vec<u16> = fill.encode_utf16().cycle().take(need).collect();
    let padding = units_str(&padding);
    if at_start { format!("{}{}", padding, s) } else { format!("{}{}", s, padding) }
}

/// Posição opcional de um método de string (indexOf, includes, startsWith...),
/// limitada a 0..=len; `default` quando ausente ou undefined.
fn str_pos(v: Option<&JsVar>, len: usize, default: usize) -> usize {
    match v {
        Some(x) if !matches!(&*x.borrow(), JsValue::Undefined) => {
            let f = to_number(x);
            if f.is_nan() { 0 } else if f <= 0.0 { 0 } else if f >= len as f64 { len } else { f as usize }
        }
        _ => default,
    }
}

fn string_method(s: &str, name: &str, args: Vec<JsVar>) -> JsVar {
    let units = str_units(s);
    let len = units.len();
    let sarg = |i: usize| args.get(i).map(to_str).unwrap_or_else(|| "undefined".to_string());
    let uarg = |i: usize| str_units(&sarg(i));
    match name {
        "toUpperCase" | "toLocaleUpperCase" => new_string(s.to_uppercase()),
        "toLowerCase" | "toLocaleLowerCase" => new_string(s.to_lowercase()),
        "trim" => new_str(s.trim()),
        "trimStart" => new_str(s.trim_start()),
        "trimEnd" => new_str(s.trim_end()),
        "charAt" => {
            let i = to_int(&arg_or_undef(&args, 0));
            new_string(if i >= 0 && (i as usize) < len { units_str(&units[i as usize..i as usize + 1]) } else { String::new() })
        }
        "charCodeAt" => {
            let i = to_int(&arg_or_undef(&args, 0));
            if i >= 0 && (i as usize) < len { new_num(units[i as usize] as f64) } else { new_num(f64::NAN) }
        }
        "codePointAt" => {
            let i = to_int(&arg_or_undef(&args, 0));
            if i < 0 || i as usize >= len {
                return new_undefined();
            }
            let (i, hi) = (i as usize, units[i as usize] as u32);
            // par substituto (alto + baixo) forma um único ponto de código
            if (0xD800..0xDC00).contains(&hi) && i + 1 < len && (0xDC00..0xE000).contains(&(units[i + 1] as u32)) {
                let lo = units[i + 1] as u32;
                return new_num((((hi - 0xD800) << 10) + (lo - 0xDC00) + 0x10000) as f64);
            }
            new_num(hi as f64)
        }
        "at" => {
            let n = to_int(&arg_or_undef(&args, 0));
            let i = if n < 0 { len as i64 + n } else { n };
            if i < 0 || i as usize >= len { new_undefined() } else { new_string(units_str(&units[i as usize..i as usize + 1])) }
        }
        "indexOf" => {
            let from = str_pos(args.get(1), len, 0);
            new_num(str_index_of(&units, &uarg(0), from).map(|p| p as f64).unwrap_or(-1.0))
        }
        "lastIndexOf" => {
            // fromIndex ausente ou NaN = procurar a partir do fim
            let from = match args.get(1) {
                Some(v) if !to_number(v).is_nan() => str_pos(Some(v), len, len),
                _ => len,
            };
            new_num(str_last_index_of(&units, &uarg(0), from).map(|p| p as f64).unwrap_or(-1.0))
        }
        "includes" => {
            let from = str_pos(args.get(1), len, 0);
            new_bool(str_index_of(&units, &uarg(0), from).is_some())
        }
        "startsWith" => {
            let from = str_pos(args.get(1), len, 0);
            new_bool(units[from..].starts_with(&uarg(0)))
        }
        "endsWith" => {
            let end = str_pos(args.get(1), len, len);
            new_bool(units[..end].ends_with(&uarg(0)))
        }
        "slice" => {
            let start = rel_index(args.first(), len, 0);
            let end = rel_index(args.get(1), len, len as i64);
            new_string(if start < end { units_str(&units[start..end]) } else { String::new() })
        }
        "substring" => {
            let clamp = |v: Option<&JsVar>, d: usize| match v {
                Some(x) if !matches!(&*x.borrow(), JsValue::Undefined) => (to_int(x).max(0) as usize).min(len),
                _ => d,
            };
            let (mut a, mut b) = (clamp(args.first(), 0), clamp(args.get(1), len));
            if a > b {
                std::mem::swap(&mut a, &mut b);
            }
            new_string(units_str(&units[a..b]))
        }
        "substr" => {
            let start = rel_index(args.first(), len, 0);
            let count = match args.get(1) { Some(c) if !is_nullish(c) => to_int(c).max(0) as usize, _ => len };
            let end = start.saturating_add(count).min(len);
            new_string(units_str(&units[start..end]))
        }
        "split" => {
            let sep = args.first();
            let limit = args.get(1).filter(|l| !is_nullish(l)).map(|l| to_int(l).max(0) as usize).unwrap_or(usize::MAX);
            let parts: Vec<String> = match sep {
                None => vec![s.to_string()],
                Some(x) if matches!(&*x.borrow(), JsValue::Undefined) => vec![s.to_string()],
                Some(x) => {
                    let sep = to_str(x);
                    if sep.is_empty() { units.iter().map(|u| units_str(std::slice::from_ref(u))).collect() } else { s.split(sep.as_str()).map(|p| p.to_string()).collect() }
                }
            };
            new_array(parts.into_iter().take(limit).map(new_string).collect())
        }
        "replace" | "replaceAll" => {
            let pat = sarg(0);
            let rep = arg_or_undef(&args, 1);
            let mut out = String::new();
            let mut rest = s;
            let mut offset = 0;
            loop {
                let pos = if pat.is_empty() && !out.is_empty() && name == "replaceAll" {
                    if rest.is_empty() { None } else { Some(rest.chars().next().unwrap().len_utf8()) }
                } else {
                    rest.find(pat.as_str())
                };
                match pos {
                    Some(p) => {
                        out.push_str(&rest[..p]);
                        let r = if is_callable(&rep) {
                            to_str(&call(&rep, vec![new_str(&pat), new_num(str_len(&s[..offset + p]) as f64), new_str(s)]))
                        } else {
                            to_str(&rep).replace("$&", &pat)
                        };
                        out.push_str(&r);
                        let adv = p + pat.len();
                        offset += adv;
                        rest = &rest[adv..];
                        if name == "replace" {
                            break;
                        }
                        if pat.is_empty() && rest.is_empty() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            out.push_str(rest);
            new_string(out)
        }
        "repeat" => {
            let n = to_number(&arg_or_undef(&args, 0));
            if n < 0.0 || n.is_infinite() {
                throw_error("RangeError", &format!("Invalid count value: {}", number_to_string(n)));
            }
            new_string(s.repeat(n as usize))
        }
        "padStart" | "padEnd" => {
            let target = to_int(&arg_or_undef(&args, 0)).max(0) as usize;
            let fill = match args.get(1) { Some(f) if !matches!(&*f.borrow(), JsValue::Undefined) => to_str(f), _ => " ".to_string() };
            new_string(pad_string(s, target, &fill, name == "padStart"))
        }
        "concat" => new_string(format!("{}{}", s, args.iter().map(to_str).collect::<String>())),
        "localeCompare" => {
            let o = sarg(0);
            new_num(match s.cmp(o.as_str()) { std::cmp::Ordering::Less => -1.0, std::cmp::Ordering::Equal => 0.0, _ => 1.0 })
        }
        "toString" | "valueOf" => new_str(s),
        _ => throw_type_error(&format!("string.{} is not a function", name)),
    }
}

/// `numero.toFixed(casas)`: arredondamento igual ao do JS (empate para cima).
pub fn to_fixed_str(x: f64, digits: usize) -> String {
    if !x.is_finite() {
        return number_to_string(x);
    }
    if x.abs() >= 1e21 {
        return number_to_string(x);
    }
    let neg = x < 0.0;
    let a = x.abs();
    let exact = format!("{:.1100}", a);
    let dot = exact.find('.').unwrap();
    let int_part = &exact[..dot];
    let frac = &exact[dot + 1..];
    let mut digits_vec: Vec<u8> = int_part.bytes().chain(frac.bytes().take(digits)).map(|b| b - b'0').collect();
    let next = frac.as_bytes()[digits] - b'0';
    if next >= 5 {
        let mut i = digits_vec.len();
        loop {
            if i == 0 {
                digits_vec.insert(0, 1);
                break;
            }
            i -= 1;
            if digits_vec[i] == 9 {
                digits_vec[i] = 0;
            } else {
                digits_vec[i] += 1;
                break;
            }
        }
    }
    let s: String = digits_vec.iter().map(|d| (d + b'0') as char).collect();
    let (ip, fp) = s.split_at(s.len() - digits);
    let mut out = String::new();
    if neg && (ip.bytes().any(|b| b != b'0') || fp.bytes().any(|b| b != b'0') || true) {
        out.push('-');
    }
    out.push_str(if ip.is_empty() { "0" } else { ip });
    if digits > 0 {
        out.push('.');
        out.push_str(fp);
    }
    out
}

pub fn to_fixed(val: &JsVar, digits: &JsVar) -> JsVar {
    let d = if matches!(&*digits.borrow(), JsValue::Undefined) { 0.0 } else { to_number(digits) };
    if !(0.0..=100.0).contains(&d) {
        throw_error("RangeError", "toFixed() digits argument must be between 0 and 100");
    }
    new_string(to_fixed_str(to_number(val), d as usize))
}

fn int_to_radix(mut n: u64, radix: u32) -> String {
    if n == 0 {
        return "0".to_string();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(std::char::from_digit((n % radix as u64) as u32, radix).unwrap());
        n /= radix as u64;
    }
    out.iter().rev().collect()
}

fn number_method(n: f64, name: &str, args: Vec<JsVar>) -> JsVar {
    match name {
        "toFixed" => to_fixed(&new_num(n), &arg_or_undef(&args, 0)),
        "toString" => {
            let radix = match args.first() { Some(r) if !is_nullish(r) => to_number(r) as u32, _ => 10 };
            if radix == 10 || !n.is_finite() || n.fract() != 0.0 {
                new_string(number_to_string(n))
            } else {
                let s = int_to_radix(n.abs() as u64, radix);
                new_string(if n < 0.0 { format!("-{}", s) } else { s })
            }
        }
        "toPrecision" => {
            if args.is_empty() || is_nullish(&args[0]) {
                return new_string(number_to_string(n));
            }
            let p = to_number(&args[0]) as i32;
            if n == 0.0 {
                return new_string(to_fixed_str(0.0, (p - 1).max(0) as usize));
            }
            let e = n.abs().log10().floor() as i32;
            if e < -6 || e >= p {
                let s = format!("{:.*e}", (p - 1).max(0) as usize, n);
                let (m, ex) = s.split_at(s.find('e').unwrap());
                let ex = &ex[1..];
                return new_string(if ex.starts_with('-') { format!("{}e{}", m, ex) } else { format!("{}e+{}", m, ex) });
            }
            new_string(to_fixed_str(n, (p - 1 - e).max(0) as usize))
        }
        "valueOf" => new_num(n),
        "toLocaleString" => new_string(number_to_string(n)),
        _ => throw_type_error(&format!("number.{} is not a function", name)),
    }
}

// =====================================================================
// Métodos de objetos especiais (Generator, Promise, Map, Set)
// =====================================================================

fn iter_result(value: JsVar, done: bool) -> JsVar { new_object(vec![("value", value), ("done", new_bool(done))]) }

fn generator_resume(obj: &JsVar, msg: ResumeMsg) -> JsVar {
    let co = match &*obj.borrow() {
        JsValue::Object(o) => match &o.borrow().internal {
            Internal::Generator(c) => c.clone(),
            _ => throw_type_error("not a generator"),
        },
        _ => throw_type_error("not a generator"),
    };
    match co.resume(msg) {
        CoMsg::Yield(v) => iter_result(v, false),
        CoMsg::Done(v) => iter_result(v, true),
        CoMsg::Threw(e) => throw(&e),
    }
}

fn map_index(m: &[(JsVar, JsVar)], k: &JsVar) -> Option<usize> { m.iter().position(|(x, _)| same_value_zero(x, k)) }

fn object_builtin_method(obj: &JsVar, o: &ObjRef, name: &str, args: &[JsVar]) -> Option<JsVar> {
    let a0 = arg_or_undef(args, 0);
    let a1 = arg_or_undef(args, 1);
    let kind = match &o.borrow().internal {
        Internal::Generator(_) => 1,
        Internal::Promise(_) => 2,
        Internal::Map(_) => 3,
        Internal::Set(_) => 4,
        _ => 0,
    };
    match (kind, name) {
        (1, "next") => Some(generator_resume(obj, ResumeMsg::Next(a0))),
        (1, "return") => Some(generator_resume(obj, ResumeMsg::Return(a0))),
        (1, "throw") => Some(generator_resume(obj, ResumeMsg::Throw(a0))),
        (2, "then") => Some(promise_then(obj, a0, a1)),
        (2, "catch") => Some(promise_then(obj, new_undefined(), a0)),
        (2, "finally") => {
            let f1 = a0.clone();
            let f2 = a0.clone();
            let ok = native("", move |_t, args| {
                if is_callable(&f1) {
                    call(&f1, vec![]);
                }
                arg_or_undef(&args, 0)
            });
            let err = native("", move |_t, args| {
                if is_callable(&f2) {
                    call(&f2, vec![]);
                }
                throw(&arg_or_undef(&args, 0))
            });
            Some(promise_then(obj, ok, err))
        }
        (3, _) | (4, _) => {
            let is_map = kind == 3;
            let r = match name {
                "get" if is_map => {
                    let b = o.borrow();
                    if let Internal::Map(m) = &b.internal { map_index(m, &a0).map(|i| m[i].1.clone()).unwrap_or_else(new_undefined) } else { new_undefined() }
                }
                "set" | "add" => {
                    let mut b = o.borrow_mut();
                    match &mut b.internal {
                        Internal::Map(m) => match map_index(m, &a0) {
                            Some(i) => m[i].1 = copy(&a1),
                            None => m.push((copy(&a0), copy(&a1))),
                        },
                        Internal::Set(s) => {
                            if !s.iter().any(|x| same_value_zero(x, &a0)) {
                                s.push(copy(&a0));
                            }
                        }
                        _ => {}
                    }
                    obj.clone()
                }
                "has" => {
                    let b = o.borrow();
                    new_bool(match &b.internal {
                        Internal::Map(m) => map_index(m, &a0).is_some(),
                        Internal::Set(s) => s.iter().any(|x| same_value_zero(x, &a0)),
                        _ => false,
                    })
                }
                "delete" => {
                    let mut b = o.borrow_mut();
                    new_bool(match &mut b.internal {
                        Internal::Map(m) => match map_index(m, &a0) {
                            Some(i) => {
                                m.remove(i);
                                true
                            }
                            None => false,
                        },
                        Internal::Set(s) => match s.iter().position(|x| same_value_zero(x, &a0)) {
                            Some(i) => {
                                s.remove(i);
                                true
                            }
                            None => false,
                        },
                        _ => false,
                    })
                }
                "clear" => {
                    match &mut o.borrow_mut().internal {
                        Internal::Map(m) => m.clear(),
                        Internal::Set(s) => s.clear(),
                        _ => {}
                    }
                    new_undefined()
                }
                "forEach" => {
                    let pairs: Vec<(JsVar, JsVar)> = match &o.borrow().internal {
                        Internal::Map(m) => m.clone(),
                        Internal::Set(s) => s.iter().map(|x| (x.clone(), x.clone())).collect(),
                        _ => vec![],
                    };
                    for (k, v) in pairs {
                        call(&a0, vec![v, k, obj.clone()]);
                    }
                    new_undefined()
                }
                "keys" | "values" | "entries" => {
                    let pairs: Vec<(JsVar, JsVar)> = match &o.borrow().internal {
                        Internal::Map(m) => m.clone(),
                        Internal::Set(s) => s.iter().map(|x| (x.clone(), x.clone())).collect(),
                        _ => vec![],
                    };
                    new_array(pairs.into_iter().map(|(k, v)| match name {
                        "keys" => k,
                        "values" => v,
                        _ => new_array(vec![k, v]),
                    }).collect())
                }
                _ => return None,
            };
            Some(r)
        }
        (_, "hasOwnProperty") => Some(new_bool(o.borrow().has_own(&to_str(&a0)))),
        (_, "toString") => Some(new_string(to_str(obj))),
        (_, "valueOf") => Some(obj.clone()),
        _ => None,
    }
}

// =====================================================================
// Co-rotinas (generators e async/await)
// =====================================================================

pub enum ResumeMsg {
    Next(JsVar),
    Throw(JsVar),
    Return(JsVar),
}
pub enum CoMsg {
    Yield(JsVar),
    Done(JsVar),
    Threw(JsVar),
}
struct GeneratorReturn;

struct CoChannels {
    to_co: Sender<SendBox<ResumeMsg>>,
    from_co: Receiver<SendBox<CoMsg>>,
}

pub struct Coroutine {
    body: RefCell<Option<Box<dyn FnOnce() -> JsVar>>>,
    chans: RefCell<Option<CoChannels>>,
    done: Cell<bool>,
    running: Cell<bool>,
}

thread_local! {
    static CO_CTX: RefCell<Option<(Sender<SendBox<CoMsg>>, Receiver<SendBox<ResumeMsg>>)>> = const { RefCell::new(None) };
    static GEN_RETURN: RefCell<Option<JsVar>> = const { RefCell::new(None) };
}

fn park_forever() -> ! {
    loop {
        std::thread::park();
    }
}

impl Coroutine {
    pub fn new(body: Box<dyn FnOnce() -> JsVar>) -> Coroutine {
        Coroutine { body: RefCell::new(Some(body)), chans: RefCell::new(None), done: Cell::new(false), running: Cell::new(false) }
    }

    pub fn resume(&self, msg: ResumeMsg) -> CoMsg {
        if self.done.get() {
            return match msg {
                ResumeMsg::Next(_) => CoMsg::Done(new_undefined()),
                ResumeMsg::Return(v) => CoMsg::Done(v),
                ResumeMsg::Throw(e) => CoMsg::Threw(e),
            };
        }
        if self.running.get() {
            throw_type_error("Generator is already running");
        }
        if self.chans.borrow().is_none() {
            match msg {
                ResumeMsg::Return(v) => {
                    self.done.set(true);
                    return CoMsg::Done(v);
                }
                ResumeMsg::Throw(e) => {
                    self.done.set(true);
                    return CoMsg::Threw(e);
                }
                ResumeMsg::Next(_) => {}
            }
            let body = self.body.borrow_mut().take().unwrap();
            let (to_co, co_rx) = channel::<SendBox<ResumeMsg>>();
            let (co_tx, from_co) = channel::<SendBox<CoMsg>>();
            let payload = SendBox((body, co_tx, co_rx));
            self.running.set(true);
            std::thread::Builder::new()
                .stack_size(64 * 1024 * 1024)
                .spawn(move || {
                    let payload = payload;
                    let SendBox((body, tx, rx)) = payload;
                    CO_CTX.with(|c| *c.borrow_mut() = Some((tx.clone(), rx)));
                    let result = {
                        match panic::catch_unwind(AssertUnwindSafe(body)) {
                            Ok(v) => CoMsg::Done(v),
                            Err(p) => {
                                if p.is::<GeneratorReturn>() {
                                    CoMsg::Done(GEN_RETURN.with(|g| g.borrow_mut().take()).unwrap_or_else(new_undefined))
                                } else {
                                    CoMsg::Threw(catch_payload(p))
                                }
                            }
                        }
                    };
                    let _ = tx.send(SendBox(result));
                    // A thread termina sem tocar em mais nenhum valor JS.
                })
                .expect("falha ao criar co-rotina");
            *self.chans.borrow_mut() = Some(CoChannels { to_co, from_co });
        } else {
            self.running.set(true);
            let chans = self.chans.borrow();
            let _ = chans.as_ref().unwrap().to_co.send(SendBox(msg));
        }
        let reply = {
            let chans = self.chans.borrow();
            chans.as_ref().unwrap().from_co.recv()
        };
        self.running.set(false);
        match reply {
            Ok(SendBox(m)) => {
                if !matches!(m, CoMsg::Yield(_)) {
                    self.done.set(true);
                }
                m
            }
            Err(_) => {
                self.done.set(true);
                CoMsg::Done(new_undefined())
            }
        }
    }
}

fn in_coroutine() -> bool { CO_CTX.with(|c| c.borrow().is_some()) }

fn suspend(v: JsVar) -> JsVar {
    let msg = CO_CTX.with(|c| {
        let b = c.borrow();
        let (tx, rx) = b.as_ref().unwrap();
        if tx.send(SendBox(CoMsg::Yield(v))).is_err() {
            park_forever();
        }
        match rx.recv() {
            Ok(SendBox(m)) => m,
            Err(_) => park_forever(),
        }
    });
    match msg {
        ResumeMsg::Next(x) => x,
        ResumeMsg::Throw(e) => throw(&e),
        ResumeMsg::Return(v) => {
            GEN_RETURN.with(|g| *g.borrow_mut() = Some(v));
            panic::panic_any(GeneratorReturn)
        }
    }
}

/// `yield valor` (dentro de um generator)
pub fn yield_value(v: &JsVar) -> JsVar { suspend(copy(v)) }

/// `yield* iteravel`
pub fn yield_all(v: &JsVar) -> JsVar {
    for item in iter(v) {
        suspend(item);
    }
    new_undefined()
}

/// `await valor`
pub fn await_value(v: &JsVar) -> JsVar {
    if in_coroutine() {
        return suspend(copy(v));
    }
    // `await` no nível superior: executa o laço de eventos até a Promise terminar.
    let p = promise_resolve(v);
    loop {
        let state = promise_state(&p);
        match state {
            Some(PState::Fulfilled(x)) => return x,
            Some(PState::Rejected(e)) => {
                mark_handled(&p);
                throw(&e)
            }
            _ => {
                if !run_one_event() {
                    throw_error("Error", "await: a Promise nunca foi resolvida");
                }
            }
        }
    }
}

fn async_step(co: Rc<Coroutine>, promise: JsVar, msg: ResumeMsg) {
    match co.resume(msg) {
        CoMsg::Yield(awaited) => {
            let p = promise_resolve(&awaited);
            let (co1, co2) = (co.clone(), co);
            let (p1, p2) = (promise.clone(), promise);
            promise_subscribe(&p, Box::new(move |v| async_step(co1, p1, ResumeMsg::Next(v))), Box::new(move |e| async_step(co2, p2, ResumeMsg::Throw(e))));
        }
        CoMsg::Done(v) => resolve_promise(&promise, &v),
        CoMsg::Threw(e) => reject_promise(&promise, &e),
    }
}

// =====================================================================
// Promises, timers e laço de eventos
// =====================================================================

#[derive(Clone)]
pub enum PState {
    Pending,
    Fulfilled(JsVar),
    Rejected(JsVar),
}

type Callback = Box<dyn FnOnce(JsVar)>;

pub struct PromiseState {
    state: PState,
    reactions: Vec<(Callback, Callback)>,
    handled: bool,
}

struct Timer {
    id: u64,
    due: Instant,
    seq: u64,
    callback: JsVar,
    args: Vec<JsVar>,
    interval: Option<Duration>,
}

static MICROTASKS: Shared<std::collections::VecDeque<Box<dyn FnOnce()>>> = Shared(RefCell::new(std::collections::VecDeque::new()));
static TIMERS: Shared<Vec<Timer>> = Shared(RefCell::new(Vec::new()));
static TIMER_SEQ: Shared<u64> = Shared(RefCell::new(0));
static UNHANDLED: Shared<Vec<JsVar>> = Shared(RefCell::new(Vec::new()));
static GLOBALS: Shared<Vec<(String, JsVar)>> = Shared(RefCell::new(Vec::new()));

fn queue_microtask(f: Box<dyn FnOnce()>) { MICROTASKS.0.borrow_mut().push_back(f); }

fn new_promise_value() -> JsVar {
    let cls = global("Promise");
    let mut o = JsObject::plain();
    if let JsValue::Object(p) = &*get(&cls, "prototype").borrow() {
        o.proto = Some(p.clone());
    }
    o.class_name = Some("Promise".to_string());
    o.internal = Internal::Promise(Rc::new(RefCell::new(PromiseState { state: PState::Pending, reactions: Vec::new(), handled: false })));
    obj_from(o)
}

fn promise_cell(p: &JsVar) -> Option<Rc<RefCell<PromiseState>>> {
    match &*p.borrow() {
        JsValue::Object(o) => match &o.borrow().internal {
            Internal::Promise(s) => Some(s.clone()),
            _ => None,
        },
        _ => None,
    }
}

fn promise_state(p: &JsVar) -> Option<PState> { promise_cell(p).map(|c| c.borrow().state.clone()) }

fn mark_handled(p: &JsVar) {
    if let Some(c) = promise_cell(p) {
        c.borrow_mut().handled = true;
    }
    UNHANDLED.0.borrow_mut().retain(|x| !strict_equals(x, p));
}

fn settle(p: &JsVar, state: PState) {
    let cell = match promise_cell(p) {
        Some(c) => c,
        None => return,
    };
    let reactions = {
        let mut st = cell.borrow_mut();
        if !matches!(st.state, PState::Pending) {
            return;
        }
        st.state = state.clone();
        std::mem::take(&mut st.reactions)
    };
    if let PState::Rejected(_) = &state {
        if reactions.is_empty() && !cell.borrow().handled {
            UNHANDLED.0.borrow_mut().push(p.clone());
        }
    }
    for (ok, err) in reactions {
        match &state {
            PState::Fulfilled(v) => {
                let v = v.clone();
                queue_microtask(Box::new(move || ok(v)));
            }
            PState::Rejected(e) => {
                let e = e.clone();
                queue_microtask(Box::new(move || err(e)));
            }
            PState::Pending => {}
        }
    }
}

fn is_thenable(v: &JsVar) -> Option<JsVar> {
    match &*v.borrow() {
        JsValue::Object(o) => obj_lookup(o, "then").filter(is_callable),
        _ => None,
    }
}

fn resolve_promise(p: &JsVar, v: &JsVar) {
    if strict_equals(p, v) {
        reject_promise(p, &construct(&global("TypeError"), vec![new_str("Chaining cycle detected for promise")]));
        return;
    }
    if promise_cell(v).is_some() {
        let (p1, p2) = (p.clone(), p.clone());
        let src = v.clone();
        queue_microtask(Box::new(move || {
            promise_subscribe(&src, Box::new(move |x| resolve_promise(&p1, &x)), Box::new(move |e| reject_promise(&p2, &e)));
        }));
        return;
    }
    if let Some(then) = is_thenable(v) {
        let (p1, p2) = (p.clone(), p.clone());
        let target = v.clone();
        queue_microtask(Box::new(move || {
            let res = native("", move |_t, a| {
                resolve_promise(&p1, &arg_or_undef(&a, 0));
                new_undefined()
            });
            let rej = native("", move |_t, a| {
                reject_promise(&p2, &arg_or_undef(&a, 0));
                new_undefined()
            });
            let rej2 = rej.clone();
            if let Err(e) = try_block(|| {
                call_this(&then, target, vec![res, rej]);
                Flow::Normal
            }) {
                call(&rej2, vec![e]);
            }
        }));
        return;
    }
    settle(p, PState::Fulfilled(copy(v)));
}

fn reject_promise(p: &JsVar, e: &JsVar) { settle(p, PState::Rejected(copy(e))); }

fn promise_subscribe(p: &JsVar, ok: Callback, err: Callback) {
    let cell = match promise_cell(p) {
        Some(c) => c,
        None => return ok(p.clone()),
    };
    mark_handled(p);
    let state = cell.borrow().state.clone();
    match state {
        PState::Pending => cell.borrow_mut().reactions.push((ok, err)),
        PState::Fulfilled(v) => queue_microtask(Box::new(move || ok(v))),
        PState::Rejected(e) => queue_microtask(Box::new(move || err(e))),
    }
}

/// `Promise.resolve(v)`
pub fn promise_resolve(v: &JsVar) -> JsVar {
    if promise_cell(v).is_some() {
        return v.clone();
    }
    let p = new_promise_value();
    resolve_promise(&p, v);
    p
}

fn promise_then(p: &JsVar, on_ok: JsVar, on_err: JsVar) -> JsVar {
    let result = new_promise_value();
    let (r1, r2) = (result.clone(), result.clone());
    let handler = |f: JsVar, r: JsVar, rejected: bool| -> Callback {
        Box::new(move |v: JsVar| {
            if !is_callable(&f) {
                if rejected { reject_promise(&r, &v) } else { resolve_promise(&r, &v) }
                return;
            }
            match try_block(|| Flow::Return(call(&f, vec![v]))) {
                Ok(Flow::Return(x)) => resolve_promise(&r, &x),
                Ok(_) => resolve_promise(&r, &new_undefined()),
                Err(e) => reject_promise(&r, &e),
            }
        })
    };
    promise_subscribe(p, handler(on_ok, r1, false), handler(on_err, r2, true));
    result
}

fn add_timer(cb: &JsVar, delay: &JsVar, args: Vec<JsVar>, repeat: bool) -> JsVar {
    let ms = to_number(delay);
    let ms = if ms.is_finite() && ms > 0.0 { ms } else { 0.0 };
    let dur = Duration::from_micros((ms * 1000.0) as u64);
    let seq = {
        let mut s = TIMER_SEQ.0.borrow_mut();
        *s += 1;
        *s
    };
    TIMERS.0.borrow_mut().push(Timer { id: seq, due: Instant::now() + dur, seq, callback: cb.clone(), args, interval: if repeat { Some(dur.max(Duration::from_millis(1))) } else { None } });
    new_num(seq as f64)
}

fn clear_timer(id: &JsVar) -> JsVar {
    let id = to_number(id) as u64;
    TIMERS.0.borrow_mut().retain(|t| t.id != id);
    new_undefined()
}

fn run_microtasks() {
    loop {
        let task = MICROTASKS.0.borrow_mut().pop_front();
        match task {
            Some(t) => t(),
            None => break,
        }
    }
}

fn report_uncaught(e: &JsVar, prefix: &str) -> ! {
    let _ = io::stdout().flush();
    let msg = match &*e.borrow() {
        JsValue::Object(o) if is_error_obj(o) => format!("{}\n    at <anonymous>", to_str(e)),
        _ => inspect(e),
    };
    eprintln!("{}{}", prefix, msg);
    let _ = io::stderr().flush();
    std::process::exit(1)
}

fn check_unhandled() {
    let first = UNHANDLED.0.borrow().first().cloned();
    if let Some(p) = first {
        if let Some(PState::Rejected(e)) = promise_state(&p) {
            report_uncaught(&e, "Uncaught (in promise) ");
        }
    }
}

/// Executa microtarefas e, se houver, o próximo timer. Retorna false se não há
/// mais nada a executar.
fn run_one_event() -> bool {
    run_microtasks();
    check_unhandled();
    let next = {
        let timers = TIMERS.0.borrow();
        timers.iter().enumerate().min_by_key(|(_, t)| (t.due, t.seq)).map(|(i, _)| i)
    };
    let idx = match next {
        Some(i) => i,
        None => return false,
    };
    let due = TIMERS.0.borrow()[idx].due;
    let now = Instant::now();
    if due > now {
        std::thread::sleep(due - now);
    }
    let timer = TIMERS.0.borrow_mut().remove(idx);
    let (cb, args) = (timer.callback.clone(), timer.args.clone());
    if let Some(iv) = timer.interval {
        let seq = {
            let mut s = TIMER_SEQ.0.borrow_mut();
            *s += 1;
            *s
        };
        TIMERS.0.borrow_mut().push(Timer { id: timer.id, due: Instant::now() + iv, seq, callback: timer.callback, args: timer.args, interval: Some(iv) });
    }
    if let Err(e) = try_block(|| {
        call(&cb, args);
        Flow::Normal
    }) {
        report_uncaught(&e, "Uncaught ");
    }
    run_microtasks();
    check_unhandled();
    true
}

/// Ponto de entrada do programa gerado.
pub fn run_main<F: FnOnce() + 'static>(f: F) {
    let job = SendBox(f);
    let handle = std::thread::Builder::new()
        .stack_size(512 * 1024 * 1024)
        .spawn(move || {
            let job = job;
            install_panic_hook();
            let SendBox(f) = job;
            if let Err(e) = try_block(|| {
                f();
                Flow::Normal
            }) {
                report_uncaught(&e, "Uncaught ");
            }
            while run_one_event() {}
            let _ = io::stdout().flush();
            pause();
        })
        .expect("falha ao iniciar o programa");
    let code = if handle.join().is_ok() { 0 } else { 101 };
    let _ = io::stdout().flush();
    std::process::exit(code);
}

// =====================================================================
// Objetos e funções globais (Math, JSON, Object, Array, Number, ...)
// =====================================================================

fn builtin_error_names() -> &'static [&'static str] { &["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError"] }

/// Retorna um valor global do JS (criado uma única vez).
pub fn global(name: &str) -> JsVar {
    if let Some(v) = GLOBALS.0.borrow().iter().find(|(k, _)| k == name).map(|(_, v)| v.clone()) {
        return v;
    }
    let v = create_global(name);
    GLOBALS.0.borrow_mut().push((name.to_string(), v.clone()));
    v
}

fn num_arg(args: &[JsVar], i: usize) -> f64 { args.get(i).map(to_number).unwrap_or(f64::NAN) }

fn obj_with(props: Vec<(&str, JsVar)>) -> JsVar {
    let mut o = JsObject::plain();
    for (k, v) in props {
        o.put(k, v);
    }
    obj_from(o)
}

fn math_fn(name: &'static str, f: fn(f64) -> f64) -> (&'static str, JsVar) { (name, native(name, move |_t, a| new_num(f(num_arg(&a, 0))))) }

fn js_round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

static RNG: Shared<u64> = Shared(RefCell::new(0));
fn random() -> f64 {
    let mut s = RNG.0.borrow_mut();
    if *s == 0 {
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(42);
        *s = t | 1;
    }
    let mut x = *s;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *s = x;
    (x >> 11) as f64 / (1u64 << 53) as f64
}

pub fn parse_int(s: &str, radix: Option<u32>) -> f64 {
    let t = s.trim_start();
    let (neg, mut body) = if let Some(r) = t.strip_prefix('-') { (true, r) } else if let Some(r) = t.strip_prefix('+') { (false, r) } else { (false, t) };
    let mut radix = radix.unwrap_or(0);
    if (radix == 0 || radix == 16) && (body.starts_with("0x") || body.starts_with("0X")) {
        body = &body[2..];
        radix = 16;
    }
    if radix == 0 {
        radix = 10;
    }
    if !(2..=36).contains(&radix) {
        return f64::NAN;
    }
    let digits: String = body.chars().take_while(|c| c.is_digit(radix)).collect();
    if digits.is_empty() {
        return f64::NAN;
    }
    let mut v = 0.0;
    for c in digits.chars() {
        v = v * radix as f64 + c.to_digit(radix).unwrap() as f64;
    }
    if neg { -v } else { v }
}

pub fn parse_float(s: &str) -> f64 {
    let t = s.trim_start();
    let b = t.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    if t[i..].starts_with("Infinity") {
        return if t.starts_with('-') { f64::NEG_INFINITY } else { f64::INFINITY };
    }
    let start_digits = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
    }
    if i == start_digits || &t[start_digits..i] == "." {
        return f64::NAN;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        let mut j = i + 1;
        if j < b.len() && (b[j] == b'+' || b[j] == b'-') {
            j += 1;
        }
        let ds = j;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        if j > ds {
            i = j;
        }
    }
    t[..i].parse().unwrap_or(f64::NAN)
}

fn json_quote(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn json_stringify(v: &JsVar, indent: &str, cur: &str) -> Option<String> {
    let val = v.borrow().clone();
    match val {
        JsValue::Undefined | JsValue::Function(_) => None,
        JsValue::Null => Some("null".to_string()),
        JsValue::Boolean(b) => Some(b.to_string()),
        JsValue::Number(n) => Some(if n.is_finite() { number_to_string(n) } else { "null".to_string() }),
        JsValue::String(s) => Some(json_quote(&s)),
        JsValue::Array(a) => {
            let items = a.borrow().clone();
            if items.is_empty() {
                return Some("[]".to_string());
            }
            let inner = format!("{}{}", cur, indent);
            let parts: Vec<String> = items.iter().map(|x| json_stringify(x, indent, &inner).unwrap_or_else(|| "null".to_string())).collect();
            Some(if indent.is_empty() { format!("[{}]", parts.join(",")) } else { format!("[\n{}{}\n{}]", inner, parts.join(&format!(",\n{}", inner)), cur) })
        }
        JsValue::Object(o) => {
            if let Some(f) = obj_lookup(&o, "toJSON") {
                return json_stringify(&call_this(&f, v.clone(), vec![]), indent, cur);
            }
            if is_error_obj(&o) {
                return Some("{}".to_string());
            }
            let props = o.borrow().props.clone();
            let inner = format!("{}{}", cur, indent);
            let sep = if indent.is_empty() { ":" } else { ": " };
            let parts: Vec<String> = props.iter().filter_map(|(k, x)| json_stringify(x, indent, &inner).map(|s| format!("{}{}{}", json_quote(k), sep, s))).collect();
            if parts.is_empty() {
                return Some("{}".to_string());
            }
            Some(if indent.is_empty() { format!("{{{}}}", parts.join(",")) } else { format!("{{\n{}{}\n{}}}", inner, parts.join(&format!(",\n{}", inner)), cur) })
        }
    }
}

struct JsonParser<'a> {
    s: &'a [char],
    i: usize,
}
impl<'a> JsonParser<'a> {
    fn fail(&self) -> ! {
        let msg = if self.i >= self.s.len() {
            "Unexpected end of JSON input".to_string()
        } else {
            format!("Unexpected token '{}', \"{}\" is not valid JSON", self.s[self.i], self.s.iter().collect::<String>())
        };
        throw_error("SyntaxError", &msg)
    }
    fn ws(&mut self) {
        while self.i < self.s.len() && self.s[self.i].is_whitespace() {
            self.i += 1;
        }
    }
    fn eat(&mut self, c: char) {
        self.ws();
        if self.i < self.s.len() && self.s[self.i] == c {
            self.i += 1;
        } else {
            self.fail()
        }
    }
    fn value(&mut self) -> JsVar {
        self.ws();
        if self.i >= self.s.len() {
            self.fail();
        }
        match self.s[self.i] {
            '{' => {
                self.i += 1;
                let obj = new_object(vec![]);
                self.ws();
                if self.i < self.s.len() && self.s[self.i] == '}' {
                    self.i += 1;
                    return obj;
                }
                loop {
                    self.ws();
                    let k = match self.value_string() { Some(k) => k, None => self.fail() };
                    self.eat(':');
                    let v = self.value();
                    set(&obj, &k, &v);
                    self.ws();
                    if self.i < self.s.len() && self.s[self.i] == ',' {
                        self.i += 1;
                        continue;
                    }
                    self.eat('}');
                    return obj;
                }
            }
            '[' => {
                self.i += 1;
                let mut items = Vec::new();
                self.ws();
                if self.i < self.s.len() && self.s[self.i] == ']' {
                    self.i += 1;
                    return new_array(items);
                }
                loop {
                    items.push(self.value());
                    self.ws();
                    if self.i < self.s.len() && self.s[self.i] == ',' {
                        self.i += 1;
                        continue;
                    }
                    self.eat(']');
                    return new_array(items);
                }
            }
            '"' => {
                let s = self.value_string().unwrap();
                new_string(s)
            }
            't' | 'f' | 'n' => {
                for (word, v) in [("true", new_bool(true)), ("false", new_bool(false)), ("null", new_null())] {
                    let w: Vec<char> = word.chars().collect();
                    if self.s[self.i..].starts_with(&w) {
                        self.i += w.len();
                        return v;
                    }
                }
                self.fail()
            }
            _ => {
                let start = self.i;
                while self.i < self.s.len() && "+-0123456789.eE".contains(self.s[self.i]) {
                    self.i += 1;
                }
                let t: String = self.s[start..self.i].iter().collect();
                match t.parse::<f64>() {
                    Ok(n) if !t.is_empty() => new_num(n),
                    _ => {
                        self.i = start;
                        self.fail()
                    }
                }
            }
        }
    }
    fn value_string(&mut self) -> Option<String> {
        if self.i >= self.s.len() || self.s[self.i] != '"' {
            return None;
        }
        self.i += 1;
        let mut out = String::new();
        while self.i < self.s.len() {
            let c = self.s[self.i];
            self.i += 1;
            match c {
                '"' => return Some(out),
                '\\' => {
                    let e = self.s.get(self.i).copied().unwrap_or(' ');
                    self.i += 1;
                    match e {
                        'n' => out.push('\n'),
                        't' => out.push('\t'),
                        'r' => out.push('\r'),
                        'b' => out.push('\u{8}'),
                        'f' => out.push('\u{c}'),
                        'u' => {
                            let hex: String = self.s[self.i..(self.i + 4).min(self.s.len())].iter().collect();
                            self.i += 4;
                            out.push(u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32).unwrap_or('\u{fffd}'));
                        }
                        other => out.push(other),
                    }
                }
                c => out.push(c),
            }
        }
        self.fail()
    }
}

fn create_error_class(name: &str) -> JsVar {
    let cls_name = name.to_string();
    let cls = native(name, move |this: JsVar, args: Vec<JsVar>| {
        let is_err_obj = match &*this.borrow() {
            JsValue::Object(o) => matches!(o.borrow().internal, Internal::Error),
            _ => false,
        };
        if !is_err_obj {
            return construct(&global(&cls_name), args);
        }
        if let Some(m) = args.first() {
            if !matches!(&*m.borrow(), JsValue::Undefined) {
                set(&this, "message", &new_string(to_str(m)));
            }
        }
        new_undefined()
    });
    let mut proto = JsObject::plain();
    proto.put("name", new_str(name));
    proto.put("message", new_str(""));
    if name != "Error" {
        if let JsValue::Object(p) = &*get(&global("Error"), "prototype").borrow() {
            proto.proto = Some(p.clone());
        }
    }
    // `erro.constructor` aponta para a classe (ex.: e.constructor === TypeError)
    proto.put("constructor", cls.clone());
    let proto = obj_from(proto);
    if let JsValue::Function(f) = &*cls.borrow() {
        f.props.borrow_mut().push(("prototype".to_string(), proto));
    }
    cls
}

fn new_collection(this: &JsVar, is_map: bool, init: Option<&JsVar>) -> JsVar {
    let target = if matches!(&*this.borrow(), JsValue::Object(_)) { this.clone() } else { throw_type_error(&format!("Constructor {} requires 'new'", if is_map { "Map" } else { "Set" })) };
    if let JsValue::Object(o) = &*target.borrow() {
        o.borrow_mut().internal = if is_map { Internal::Map(Vec::new()) } else { Internal::Set(Vec::new()) };
    }
    if let Some(src) = init {
        if !is_nullish(src) {
            for item in iter(src) {
                if is_map {
                    call_method(&target, "set", vec![get(&item, "0"), get(&item, "1")]);
                } else {
                    call_method(&target, "add", vec![item]);
                }
            }
        }
    }
    new_undefined()
}

fn create_global(name: &str) -> JsVar {
    match name {
        "console" => obj_with(vec![
            ("log", native("log", |_t, a| log(&a.iter().collect::<Vec<_>>()))),
            ("info", native("info", |_t, a| log(&a.iter().collect::<Vec<_>>()))),
            ("debug", native("debug", |_t, a| log(&a.iter().collect::<Vec<_>>()))),
            ("error", native("error", |_t, a| log_error(&a.iter().collect::<Vec<_>>()))),
            ("warn", native("warn", |_t, a| log_error(&a.iter().collect::<Vec<_>>()))),
        ]),
        "Math" => obj_with(vec![
            ("PI", new_num(std::f64::consts::PI)),
            ("E", new_num(std::f64::consts::E)),
            ("LN2", new_num(std::f64::consts::LN_2)),
            ("LN10", new_num(std::f64::consts::LN_10)),
            ("SQRT2", new_num(std::f64::consts::SQRT_2)),
            math_fn("abs", f64::abs),
            math_fn("floor", f64::floor),
            math_fn("ceil", f64::ceil),
            math_fn("round", js_round),
            math_fn("trunc", f64::trunc),
            math_fn("sign", |x| if x.is_nan() { f64::NAN } else if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { x }),
            math_fn("sqrt", f64::sqrt),
            math_fn("cbrt", f64::cbrt),
            math_fn("log", f64::ln),
            math_fn("log2", f64::log2),
            math_fn("log10", f64::log10),
            math_fn("exp", f64::exp),
            math_fn("sin", f64::sin),
            math_fn("cos", f64::cos),
            math_fn("tan", f64::tan),
            math_fn("asin", f64::asin),
            math_fn("acos", f64::acos),
            math_fn("atan", f64::atan),
            ("atan2", native("atan2", |_t, a| new_num(num_arg(&a, 0).atan2(num_arg(&a, 1))))),
            ("pow", native("pow", |_t, a| pow(&arg_or_undef(&a, 0), &arg_or_undef(&a, 1)))),
            ("random", native("random", |_t, _a| new_num(random()))),
            ("hypot", native("hypot", |_t, a| new_num(a.iter().map(|x| to_number(x).powi(2)).sum::<f64>().sqrt()))),
            ("max", native("max", |_t, a| {
                let mut m = f64::NEG_INFINITY;
                for x in &a {
                    let n = to_number(x);
                    if n.is_nan() {
                        return new_num(f64::NAN);
                    }
                    if n > m {
                        m = n;
                    }
                }
                new_num(m)
            })),
            ("min", native("min", |_t, a| {
                let mut m = f64::INFINITY;
                for x in &a {
                    let n = to_number(x);
                    if n.is_nan() {
                        return new_num(f64::NAN);
                    }
                    if n < m {
                        m = n;
                    }
                }
                new_num(m)
            })),
        ]),
        "JSON" => obj_with(vec![
            ("stringify", native("stringify", |_t, a| {
                let v = arg_or_undef(&a, 0);
                let indent = match a.get(2) {
                    Some(x) => match &*x.borrow() {
                        JsValue::Number(n) => " ".repeat((*n).clamp(0.0, 10.0) as usize),
                        JsValue::String(s) => s.chars().take(10).collect(),
                        _ => String::new(),
                    },
                    None => String::new(),
                };
                match json_stringify(&v, &indent, "") {
                    Some(s) => new_string(s),
                    None => new_undefined(),
                }
            })),
            ("parse", native("parse", |_t, a| {
                let s: Vec<char> = to_str(&arg_or_undef(&a, 0)).chars().collect();
                let mut p = JsonParser { s: &s, i: 0 };
                let v = p.value();
                p.ws();
                if p.i < s.len() {
                    p.fail();
                }
                v
            })),
        ]),
        "Object" => {
            let o = native("Object", |_t, a| match a.first() {
                Some(v) if !is_nullish(v) => v.clone(),
                _ => new_object(vec![]),
            });
            set(&o, "keys", &native("keys", |_t, a| new_array(own_keys(&arg_or_undef(&a, 0)).iter().map(|k| new_str(k)).collect())));
            set(&o, "values", &native("values", |_t, a| {
                let v = arg_or_undef(&a, 0);
                new_array(own_keys(&v).iter().map(|k| get(&v, k)).collect())
            }));
            set(&o, "entries", &native("entries", |_t, a| {
                let v = arg_or_undef(&a, 0);
                new_array(own_keys(&v).iter().map(|k| new_array(vec![new_str(k), get(&v, k)])).collect())
            }));
            set(&o, "assign", &native("assign", |_t, a| {
                let target = arg_or_undef(&a, 0);
                for src in a.iter().skip(1) {
                    if !is_nullish(src) {
                        object_spread(&target, src);
                    }
                }
                target
            }));
            set(&o, "fromEntries", &native("fromEntries", |_t, a| {
                let out = new_object(vec![]);
                for pair in iter(&arg_or_undef(&a, 0)) {
                    set_key(&out, &get(&pair, "0"), &get(&pair, "1"));
                }
                out
            }));
            set(&o, "freeze", &native("freeze", |_t, a| arg_or_undef(&a, 0)));
            set(&o, "create", &native("create", |_t, a| {
                let mut o = JsObject::plain();
                if let JsValue::Object(p) = &*arg_or_undef(&a, 0).borrow() {
                    o.proto = Some(p.clone());
                }
                obj_from(o)
            }));
            set(&o, "getPrototypeOf", &native("getPrototypeOf", |_t, a| match &*arg_or_undef(&a, 0).borrow() {
                JsValue::Object(o) => match &o.borrow().proto {
                    Some(p) => wrap(JsValue::Object(p.clone())),
                    None => new_null(),
                },
                _ => new_null(),
            }));
            o
        }
        "Array" => {
            let a = native("Array", |_t, a| {
                if a.len() == 1 {
                    if let JsValue::Number(n) = &*a[0].borrow() {
                        return new_array((0..*n as usize).map(|_| new_undefined()).collect());
                    }
                }
                new_array(a)
            });
            set(&a, "isArray", &native("isArray", |_t, a| new_bool(matches!(&*arg_or_undef(&a, 0).borrow(), JsValue::Array(_)))));
            set(&a, "of", &native("of", |_t, a| new_array(a)));
            set(&a, "from", &native("from", |_t, a| {
                let src = arg_or_undef(&a, 0);
                let items: Vec<JsVar> = match &*src.borrow() {
                    JsValue::Object(o) if obj_lookup(o, "next").is_none() && !matches!(o.borrow().internal, Internal::Map(_) | Internal::Set(_) | Internal::Generator(_)) => {
                        let n = to_number(&obj_lookup(o, "length").unwrap_or_else(new_undefined));
                        let n = if n.is_nan() { 0 } else { n as usize };
                        (0..n).map(|i| obj_lookup(o, &i.to_string()).unwrap_or_else(new_undefined)).collect()
                    }
                    _ => Vec::new(),
                };
                let items = if items.is_empty() && !matches!(&*src.borrow(), JsValue::Object(o) if obj_lookup(o, "length").is_some()) { iter(&src).collect() } else { items };
                match a.get(1) {
                    Some(f) if is_callable(f) => new_array(items.into_iter().enumerate().map(|(i, x)| call(f, vec![x, new_num(i as f64)])).collect()),
                    _ => new_array(items),
                }
            }));
            a
        }
        "Number" => {
            let n = native("Number", |_t, a| new_num(if a.is_empty() { 0.0 } else { to_number(&a[0]) }));
            set(&n, "isInteger", &native("isInteger", |_t, a| new_bool(matches!(&*arg_or_undef(&a, 0).borrow(), JsValue::Number(x) if x.is_finite() && x.fract() == 0.0))));
            set(&n, "isSafeInteger", &native("isSafeInteger", |_t, a| new_bool(matches!(&*arg_or_undef(&a, 0).borrow(), JsValue::Number(x) if x.is_finite() && x.fract() == 0.0 && x.abs() <= 9007199254740991.0))));
            set(&n, "isFinite", &native("isFinite", |_t, a| new_bool(matches!(&*arg_or_undef(&a, 0).borrow(), JsValue::Number(x) if x.is_finite()))));
            set(&n, "isNaN", &native("isNaN", |_t, a| new_bool(matches!(&*arg_or_undef(&a, 0).borrow(), JsValue::Number(x) if x.is_nan()))));
            set(&n, "parseFloat", &global("parseFloat"));
            set(&n, "parseInt", &global("parseInt"));
            set(&n, "MAX_SAFE_INTEGER", &new_num(9007199254740991.0));
            set(&n, "MIN_SAFE_INTEGER", &new_num(-9007199254740991.0));
            set(&n, "EPSILON", &new_num(f64::EPSILON));
            set(&n, "MAX_VALUE", &new_num(f64::MAX));
            set(&n, "MIN_VALUE", &new_num(5e-324));
            set(&n, "POSITIVE_INFINITY", &new_num(f64::INFINITY));
            set(&n, "NEGATIVE_INFINITY", &new_num(f64::NEG_INFINITY));
            set(&n, "NaN", &new_num(f64::NAN));
            n
        }
        "String" => native("String", |_t, a| new_string(if a.is_empty() { String::new() } else { to_str(&a[0]) })),
        "Boolean" => native("Boolean", |_t, a| new_bool(a.first().map(is_truthy).unwrap_or(false))),
        "parseInt" => native("parseInt", |_t, a| {
            let radix = match a.get(1) { Some(r) if !is_nullish(r) => Some(to_number(r) as u32), _ => None };
            new_num(parse_int(&to_str(&arg_or_undef(&a, 0)), radix))
        }),
        "parseFloat" => native("parseFloat", |_t, a| new_num(parse_float(&to_str(&arg_or_undef(&a, 0))))),
        "isNaN" => native("isNaN", |_t, a| new_bool(num_arg(&a, 0).is_nan())),
        "isFinite" => native("isFinite", |_t, a| new_bool(num_arg(&a, 0).is_finite())),
        "Error" | "TypeError" | "RangeError" | "SyntaxError" | "ReferenceError" | "EvalError" => create_error_class(name),
        "Map" => native("Map", |t, a| new_collection(&t, true, a.first())),
        "Set" => native("Set", |t, a| new_collection(&t, false, a.first())),
        "Promise" => {
            let p = native("Promise", |this: JsVar, a: Vec<JsVar>| {
                let is_obj = matches!(&*this.borrow(), JsValue::Object(_));
                if !is_obj {
                    throw_type_error("Promise constructor cannot be invoked without 'new'");
                }
                let exec = arg_or_undef(&a, 0);
                if !is_callable(&exec) {
                    throw_type_error(&format!("Promise resolver {} is not a function", inspect(&exec)));
                }
                if let JsValue::Object(o) = &*this.borrow() {
                    o.borrow_mut().internal = Internal::Promise(Rc::new(RefCell::new(PromiseState { state: PState::Pending, reactions: Vec::new(), handled: false })));
                }
                let (p1, p2) = (this.clone(), this.clone());
                let res = native("resolve", move |_t, a| {
                    resolve_promise(&p1, &arg_or_undef(&a, 0));
                    new_undefined()
                });
                let rej = native("reject", move |_t, a| {
                    reject_promise(&p2, &arg_or_undef(&a, 0));
                    new_undefined()
                });
                let rej2 = rej.clone();
                if let Err(e) = try_block(|| {
                    call(&exec, vec![res, rej]);
                    Flow::Normal
                }) {
                    call(&rej2, vec![e]);
                }
                new_undefined()
            });
            set(&p, "resolve", &native("resolve", |_t, a| promise_resolve(&arg_or_undef(&a, 0))));
            set(&p, "reject", &native("reject", |_t, a| {
                let p = new_promise_value();
                reject_promise(&p, &arg_or_undef(&a, 0));
                p
            }));
            set(&p, "all", &native("all", |_t, a| promise_all(&arg_or_undef(&a, 0), false)));
            set(&p, "allSettled", &native("allSettled", |_t, a| promise_all(&arg_or_undef(&a, 0), true)));
            set(&p, "race", &native("race", |_t, a| {
                let result = new_promise_value();
                for item in iter(&arg_or_undef(&a, 0)) {
                    let (r1, r2) = (result.clone(), result.clone());
                    promise_subscribe(&promise_resolve(&item), Box::new(move |v| resolve_promise(&r1, &v)), Box::new(move |e| reject_promise(&r2, &e)));
                }
                result
            }));
            p
        }
        "setTimeout" => native("setTimeout", |_t, a| add_timer(&arg_or_undef(&a, 0), &arg_or_undef(&a, 1), a.iter().skip(2).cloned().collect(), false)),
        "setInterval" => native("setInterval", |_t, a| add_timer(&arg_or_undef(&a, 0), &arg_or_undef(&a, 1), a.iter().skip(2).cloned().collect(), true)),
        "clearTimeout" | "clearInterval" => native(name, |_t, a| clear_timer(&arg_or_undef(&a, 0))),
        "queueMicrotask" => native("queueMicrotask", |_t, a| {
            let f = arg_or_undef(&a, 0);
            queue_microtask(Box::new(move || {
                call(&f, vec![]);
            }));
            new_undefined()
        }),
        "prompt" => native("prompt", |_t, a| prompt(&a.iter().collect::<Vec<_>>())),
        "globalThis" => new_object(vec![]),
        _ => throw_error("ReferenceError", &format!("{} is not defined", name)),
    }
}

fn promise_all(list: &JsVar, settled: bool) -> JsVar {
    let result = new_promise_value();
    let items: Vec<JsVar> = iter(list).collect();
    let n = items.len();
    let values = Rc::new(RefCell::new(vec![new_undefined(); n]));
    let remaining = Rc::new(Cell::new(n));
    if n == 0 {
        resolve_promise(&result, &new_array(vec![]));
    }
    for (i, item) in items.into_iter().enumerate() {
        let (v1, v2) = (values.clone(), values.clone());
        let (c1, c2) = (remaining.clone(), remaining.clone());
        let (r1, r2) = (result.clone(), result.clone());
        let ok: Callback = Box::new(move |v| {
            v1.borrow_mut()[i] = if settled { new_object(vec![("status", new_str("fulfilled")), ("value", v)]) } else { v };
            c1.set(c1.get() - 1);
            if c1.get() == 0 {
                let all = v1.borrow().clone();
                resolve_promise(&r1, &new_array(all));
            }
        });
        let err: Callback = Box::new(move |e| {
            if settled {
                v2.borrow_mut()[i] = new_object(vec![("status", new_str("rejected")), ("reason", e)]);
                c2.set(c2.get() - 1);
                if c2.get() == 0 {
                    let all = v2.borrow().clone();
                    resolve_promise(&r2, &new_array(all));
                }
            } else {
                reject_promise(&r2, &e);
            }
        });
        promise_subscribe(&promise_resolve(&item), ok, err);
    }
    result
}

/// Classe sem `constructor` explícito.
pub fn new_class_default(name: &str, parent: Option<&JsVar>) -> JsVar {
    new_class(name, parent, None::<fn(JsVar, Vec<JsVar>) -> JsVar>)
}

pub fn is_undefined(v: &JsVar) -> bool { matches!(&*v.borrow(), JsValue::Undefined) }
