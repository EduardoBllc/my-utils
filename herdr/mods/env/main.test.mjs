import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Um Herdr falso: elementos que guardam id, textos e handlers, e um disco em memória.
const el = () => {
  const no = { filhos: [], on: {} };
  const p = new Proxy({}, {
    get: (_, k) => {
      if (k === "no") return no;
      if (k === "id") return (id) => { no.id = id; return p; };
      if (k === "child") return (c) => { no.filhos.push(c); return p; };
      if (k === "children") return (cs) => { no.filhos.push(...cs); return p; };
      if (k === "when") return (cond, f) => (cond ? f(p) : p);
      if (k === "on_action") return (nome, f) => { no.on[nome] = f; return p; };
      if (String(k).startsWith("on_")) return (f) => { no.on[k] = f; return p; };
      return () => p;
    },
  });
  return p;
};
class Campo {
  constructor(o = {}) { this.v = o.value ?? ""; this.on_ = {}; }
  value() { return this.v; }
  set_value(v) { this.v = v; }
  set_masked(m) { this.mascarado = m; }
  on(e, f) { this.on_[e] = f; }
  focus() { Campo.foco = this; }
  release() { this.solto = true; }
}
const F = (globalThis.falso = {
  kit: { View: class {}, div: el, svg: el },
  base: { v_flex: el, h_flex: el, Input: { new: el }, InputState: { new: (o) => new Campo(o) }, ScrollHandle: { new: () => ({ scroll_to_item() {} }) } },
  herdr: {
    theme: () => ({}), settings: () => ({}), checking: () => false, props: () => ({ overlay: "o1" }),
    focused: () => F.foco, spaces: () => F.espacos,
    exec: async (_c, args, o) => { F.exec = { args, on: o?.on ?? null }; return { code: 0, stdout: F.achados, stderr: "" }; },
    readTextFile: async (c) => F.disco.get(c) ?? null,
    writeTextFile: async (c, t, esperado) => {
      if ((F.disco.get(c) ?? null) !== esperado) throw new Error("stale");
      F.disco.set(c, t);
    },
    notify: (n) => F.avisos.push(n), closeOverlay: () => { F.fechado = true; },
  },
});
const NOMES = { "gpui-kit": "kit", "gpui-base": "base", herdr: "herdr" };
registerHooks({
  resolve: (s, c, prox) => (NOMES[s] ? { url: `falso:${NOMES[s]}`, shortCircuit: true } : prox(s, c)),
  load: (u, c, prox) => (u.startsWith("falso:")
    ? { format: "module", shortCircuit: true, source: Object.keys(F[u.slice(6)]).map((k) => `export const ${k} = globalThis.falso.${u.slice(6)}.${k};`).join("\n") }
    : prox(u, c)),
});
const { default: Env } = await import("./main.js");

async function abrir(disco, { aqui = "/r", maquina = null } = {}) {
  Object.assign(F, { disco: new Map(Object.entries(disco)), avisos: [], fechado: false,
    foco: { space: "s1", cwd: aqui }, espacos: [{ id: "s1", folder: "/r", machine: maquina }],
    achados: [aqui, "/r", ...Object.keys(disco)].join("\n") + "\n" });
  const pend = [], ligadas = [];
  const cx = { notify() {}, stop_propagation() {}, bind_keys: (bs) => ligadas.push(...bs), focus_handle: () => ({ focus() {}, is_focused: () => false }),
    spawn: (f) => pend.push(f(cx)), timer: { after() {} } };
  const v = new Env();
  const assenta = async () => { while (pend.length) await pend.shift(); };
  const todos = (e = v.render(cx)) => [e, ...e.no.filhos.flatMap((f) => (f?.no ? todos(f) : []))];
  const textos = (e = v.render(cx)) => e.no.filhos.flatMap((f) => (f?.no ? textos(f) : [String(f)]));
  v.init({}, cx);
  await assenta();
  return {
    tela: () => textos().join(" | "),
    tem: (id) => todos().some((e) => e.no.id === id),
    clicar: async (id) => { const e = todos().find((x) => x.no.id === id); assert.ok(e, `sem ${id}`); e.no.on.on_click?.({}, cx); await assenta(); },
    // A tecla só chega ao mod pela ação que ele ligou a ela.
    tecla: async (k) => { const b = ligadas.find((x) => x.keystroke === k); assert.ok(b, `sem ${k}`); v.render(cx).no.on[b.action]({}, cx); await assenta(); },
    digitar: (nome, valor) => { const c = v.estados.get(nome); c.v = valor; c.on_.change?.({}, cx); },
    valor: (nome) => v.estados.get(nome).v,
    mascarado: (nome) => v.estados.get(nome).mascarado === true,
  };
}

const UM = { "/r/.env.example": "A=1\nSENHA=\n# B=2\n", "/r/.env": "A=x\nSENHA=s\nEXTRA=e\n" };

test("com um example só, abre direto e grava apenas o que mudou", async () => {
  const t = await abrir(UM);
  assert.equal(t.valor("A"), "x");
  assert.equal(t.valor("EXTRA"), "e");
  t.digitar("A", "y");
  await t.clicar("salvar");
  assert.equal(F.disco.get("/r/.env"), "A=y\nSENHA=s\nEXTRA=e\n");
  assert.ok(F.fechado);
});

test("cmd-s grava; o aviso não leva valores", async () => {
  const t = await abrir(UM);
  t.digitar("SENHA", "supersecreta");
  await t.tecla("cmd-s");
  assert.equal(F.disco.get("/r/.env"), "A=x\nSENHA=supersecreta\nEXTRA=e\n");
  assert.ok(!JSON.stringify(F.avisos).includes("supersecreta"));
});

test("com vários examples, a escolha decide qual .env é gravado", async () => {
  const t = await abrir({ ...UM, "/r/api/.env.example": "C=3\n" });
  await t.clicar("par-1");
  await t.clicar("salvar");
  assert.equal(F.disco.get("/r/api/.env"), "C=3\n");
  assert.equal(F.disco.get("/r/.env"), UM["/r/.env"]);
});

test("se o .env mudou no disco, não sobrescreve; recarregar mantém o digitado", async () => {
  const t = await abrir(UM);
  t.digitar("A", "y");
  F.disco.set("/r/.env", "A=x\nSENHA=outra\n");
  await t.clicar("salvar");
  assert.equal(F.disco.get("/r/.env"), "A=x\nSENHA=outra\n");
  assert.ok(!F.fechado);
  await t.clicar("recarregar");
  assert.equal(t.valor("A"), "y");
  assert.equal(t.valor("SENHA"), "outra");
  await t.clicar("salvar");
  assert.equal(F.disco.get("/r/.env"), "A=y\nSENHA=outra\n");
});

test("aspas abertas não são gravadas", async () => {
  const t = await abrir(UM);
  t.digitar("A", `"y`);
  await t.clicar("salvar");
  assert.equal(F.disco.get("/r/.env"), UM["/r/.env"]);
  assert.match(t.tela(), /aspas/);
});

test("Esc com mudanças pede confirmação antes de fechar", async () => {
  const t = await abrir(UM);
  t.digitar("A", "y");
  await t.tecla("escape");
  assert.ok(!F.fechado);
  await t.tecla("escape");
  assert.ok(F.fechado);
  assert.equal(F.disco.get("/r/.env"), UM["/r/.env"]);
});

test("segredo começa mascarado e o botão revela", async () => {
  const t = await abrir(UM);
  assert.ok(t.mascarado("SENHA") && !t.mascarado("A"));
  await t.clicar("ver-SENHA");
  assert.ok(!t.mascarado("SENHA"));
});

test("usar o valor do example preenche o campo", async () => {
  const t = await abrir(UM);
  await t.clicar("usar-B");
  await t.clicar("salvar");
  assert.equal(F.disco.get("/r/.env"), "A=x\nSENHA=s\nB=2\nEXTRA=e\n");
});

test("em outra máquina lê de lá e não oferece salvar", async () => {
  const t = await abrir(UM, { maquina: "servidor" });
  assert.equal(F.exec.on, "servidor");
  assert.ok(!t.tem("salvar"));
  t.digitar("A", "y");
  await t.tecla("cmd-s");
  assert.equal(F.disco.get("/r/.env"), UM["/r/.env"]);
});

test("sem example na pasta, diz onde procurou", async () => {
  const t = await abrir({ "/r/.env": "A=1\n" });
  assert.match(t.tela(), /\/r/);
});
