import test from "node:test";
import assert from "node:assert/strict";
import { pares, montar, aplicar, erroDe } from "./env.js";

const EXEMPLO = `# Copie para .env e preencha.

# Postgres
POSTGRES_USUARIO=iotick
POSTGRES_SENHA=
# Onde o backend encontra
# o Postgres.
POSTGRES_HOST=127.0.0.1

# Só com
# PDV_MODO=producao; sem o arquivo, a API não sobe.
# TERMINAL_SIMULADO=true
# WORKERS=8          # padrão: 2 * cpu
`;
const campo = (m, nome) => [...m.campos, ...m.extras].find((c) => c.nome === nome);

test("os campos são as variáveis do example, na ordem, com as comentadas como opcionais", () => {
  const { campos } = montar(EXEMPLO, "");
  assert.deepEqual(campos.map((c) => [c.nome, c.sugestao, c.opcional]), [
    ["POSTGRES_USUARIO", "iotick", false],
    ["POSTGRES_SENHA", "", false],
    ["POSTGRES_HOST", "127.0.0.1", false],
    ["TERMINAL_SIMULADO", "true", true],
    ["WORKERS", "8", true],
  ]);
});

test("a ajuda vem do comentário colado na variável e do comentário no fim da linha", () => {
  const m = montar(EXEMPLO, "");
  assert.equal(campo(m, "POSTGRES_USUARIO").ajuda, "Postgres");
  assert.equal(campo(m, "POSTGRES_SENHA").ajuda, "");
  assert.equal(campo(m, "POSTGRES_HOST").ajuda, "Onde o backend encontra o Postgres.");
  assert.equal(campo(m, "WORKERS").ajuda, "padrão: 2 * cpu");
});

test("comentada com espaço no valor é campo; frase que começa por NOME=valor, não", () => {
  const { campos } = montar("# NOME=Venda Online\n# AUTOR=Nome <email>\n# MODO=producao, sem o arquivo\n# LOCAL=sim liga a pasta abaixo.\n", "");
  assert.deepEqual(campos.map((c) => c.nome), ["NOME", "AUTOR"]);
});

test("variável ativa e comentada no example é um campo só, obrigatório", () => {
  const { campos } = montar("# HOST=a\nHOST=b\n# HOST=c\n", "");
  assert.deepEqual(campos.map((c) => [c.nome, c.sugestao, c.opcional]), [["HOST", "b", false]]);
});

test("o valor vem do .env; ausente é null, vazio é vazio", () => {
  const m = montar(EXEMPLO, "POSTGRES_USUARIO=eu\nPOSTGRES_SENHA=\n# POSTGRES_HOST=x\n");
  assert.equal(campo(m, "POSTGRES_USUARIO").valor, "eu");
  assert.equal(campo(m, "POSTGRES_SENHA").valor, "");
  assert.equal(campo(m, "POSTGRES_HOST").valor, null);
});

test("sem .env, os valores partem do example, como numa cópia", () => {
  const m = montar(EXEMPLO, null);
  assert.equal(campo(m, "POSTGRES_USUARIO").valor, "iotick");
  assert.equal(campo(m, "TERMINAL_SIMULADO").valor, null);
});

test("o que só existe no .env aparece à parte", () => {
  const m = montar(EXEMPLO, "POSTGRES_USUARIO=eu\nMINHA=1\n");
  assert.deepEqual(m.extras.map((c) => [c.nome, c.valor]), [["MINHA", "1"]]);
});

test("aspas ficam no valor e o comentário do fim da linha não", () => {
  const m = montar("", `A="x # y" # nota\nB=1   # nota\nC=a#b\nD= # nota\n`);
  assert.deepEqual(m.extras.map((c) => c.valor), [`"x # y"`, "1", "a#b", ""]);
});

test("segredos são reconhecidos pelo nome ou pela senha dentro da URL", () => {
  const env = "DB_SENHA=\nAPI_TOKEN=\nJWT_PUBLIC_KEY=\nJWT_ACCESS_TOKEN_TTL=\nCERTIFICADO_SENHA_ARQUIVO=\nDATABASE_URL=postgres://u:p@h/b\nSITE_URL=https://h/b\n";
  assert.deepEqual(montar("", env).extras.filter((c) => c.segredo).map((c) => c.nome), ["DB_SENHA", "API_TOKEN", "DATABASE_URL"]);
});

test("gravar troca só a linha da variável e mantém o comentário dela", () => {
  const env = "# meu\nZ=1\n\nexport POSTGRES_USUARIO=eu   # nota\nPOSTGRES_HOST=h\n";
  assert.equal(aplicar(EXEMPLO, env, { POSTGRES_USUARIO: "outro" }),
    "# meu\nZ=1\n\nexport POSTGRES_USUARIO=outro   # nota\nPOSTGRES_HOST=h\n");
});

test("gravar sem mudanças devolve o mesmo texto, inclusive CRLF e sem quebra no fim", () => {
  for (const env of ["A=1\r\nB=2\r\n", "A=1\n\n\nB = 2", ""]) assert.equal(aplicar(EXEMPLO, env, {}), env);
});

test("CRLF é mantido nas linhas trocadas e nas novas", () => {
  assert.equal(aplicar("A=\nB=\n", "A=1\r\n", { A: "2", B: "3" }), "A=2\r\nB=3\r\n");
});

test("variável repetida: vale e muda a última", () => {
  const env = "A=1\nB=0\nA=2\n";
  assert.equal(campo(montar("A=\n", env), "A").valor, "2");
  assert.equal(aplicar("A=\n", env, { A: "3" }), "A=1\nB=0\nA=3\n");
});

test("variável nova entra depois da anterior na ordem do example", () => {
  assert.equal(aplicar("A=\nB=\nC=\n", "X=0\nA=1\nC=3\n", { B: "2" }), "X=0\nA=1\nB=2\nC=3\n");
  assert.equal(aplicar("A=\nB=\n", "X=0", { A: "1" }), "X=0\nA=1");
});

test("variável comentada no .env: mesmo valor descomenta, outro valor entra abaixo", () => {
  const env = "# WORKERS=8          # padrão\nZ=1\n";
  assert.equal(aplicar(EXEMPLO, env, { WORKERS: "8" }), "WORKERS=8          # padrão\nZ=1\n");
  assert.equal(aplicar(EXEMPLO, env, { WORKERS: "4" }), "# WORKERS=8          # padrão\nWORKERS=4\nZ=1\n");
});

test("esvaziar: a obrigatória fica vazia, a opcional volta a ser comentário", () => {
  const env = "POSTGRES_USUARIO=eu\nWORKERS=4\n";
  assert.equal(aplicar(EXEMPLO, env, { POSTGRES_USUARIO: "", WORKERS: "" }), "POSTGRES_USUARIO=\n# WORKERS=4\n");
});

test("esvaziar opcional repetida não deixa a anterior valendo", () => {
  assert.equal(aplicar("# A=1\n", "A=1\nA=2\n", { A: "" }), "# A=1\n# A=2\n");
});

test("sem .env, grava o example com as mudanças", () => {
  assert.equal(aplicar("# Copie\nA=1\n# B=2\n", null, { A: "9", B: "2" }), "# Copie\nA=9\nB=2\n");
});

test("valor que o .env leria pela metade ganha aspas", () => {
  assert.equal(aplicar("A=\n", "A=\n", { A: "se #nha" }), "A='se #nha'\n");
  assert.equal(aplicar("A=\n", "A=\n", { A: "BEGIN\nabc\nEND" }), `A="BEGIN\\nabc\\nEND"\n`);
  assert.equal(aplicar("A=\n", "A=\n", { A: `"já #tem"` }), `A="já #tem"\n`);
});

test("valor com $ é gravado como digitado", () => {
  assert.equal(aplicar("A=\n", "A=1\n", { A: "$&${B}$1" }), "A=$&${B}$1\n");
});

test("aspas sem fechar são recusadas", () => {
  assert.ok(erroDe(`"abc`));
  for (const v of ["", "abc", `"abc"`, "d'água"]) assert.equal(erroDe(v), null);
});

test("valor em várias linhas é um campo só e as linhas dele não viram variáveis", () => {
  const env = `K="-----BEGIN\nA=1\n-----END"\nB=2\n`;
  const { extras } = montar("", env);
  assert.deepEqual(extras.map((c) => [c.nome, c.multilinha]), [["K", true], ["B", false]]);
  assert.equal(aplicar("", env, { B: "3" }), `K="-----BEGIN\nA=1\n-----END"\nB=3\n`);
});

test("cada example aponta para o seu .env, com os da pasta atual primeiro", () => {
  const achados = ["/r/.env.example", "/r/.env", "/r/api/.env.exemplo", "/r/api/.env.e2e.example", "/r/common.env.example", "/r/api/.env.e2e", "/r/api/env.example.md"];
  assert.deepEqual(pares(achados, "/r/api"), [
    { exemplo: "/r/api/.env.e2e.example", env: "/r/api/.env.e2e", existe: true },
    { exemplo: "/r/api/.env.exemplo", env: "/r/api/.env", existe: false },
    { exemplo: "/r/.env.example", env: "/r/.env", existe: true },
    { exemplo: "/r/common.env.example", env: "/r/common.env", existe: false },
  ]);
});
