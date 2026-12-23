// O texto do .env e do .env.example: o que vira campo e o que é gravado. Sem acesso ao Herdr nem
// ao disco. O valor é sempre o texto cru depois do "=", com as aspas: cada leitor de .env as
// interpreta de um jeito, então o formulário mostra e grava o que está no arquivo.

const VARIAVEL = /^(\s*(?:export\s+)?)([A-Za-z_][\w.]*)(\s*=)(.*)$/;
const COMENTADA = /^\s*#\s*((?:export\s+)?)([A-Za-z_]\w*)(=)(.*)$/;
const FECHADA = { '"': /^"(?:[^"\\]|\\.)*"/, "'": /^'[^']*'/ };

const SEGREDO = /SENHA|PASS|SECRET|SEGREDO|TOKEN|CHAVE|KEY|CREDENCIA|CREDENTIAL|PRIVAD|PRIVATE|HMAC|FERNET/i;
const NAO_SEGREDO = /PUBLIC|_(TTL|ARQUIVO|FILE|PATH|DIR|URL|HOST|NOME|ALGORITMO|ALGORITHM)$/i;
const SENHA_NA_URL = /:\/\/[^/\s:@]*:[^/\s@]+@/;

// { valor, sufixo, aberta }: o sufixo é o comentário do fim da linha, com o espaço antes dele.
function separar(resto) {
  const texto = resto.trimStart();
  const aspas = FECHADA[texto[0]];
  if (aspas) {
    const m = texto.match(aspas);
    if (!m) return { valor: texto.trimEnd(), sufixo: "", aberta: true };
    const depois = texto.slice(m[0].length);
    if (/^\s*(#|$)/.test(depois)) return { valor: m[0], sufixo: depois.trimEnd(), aberta: false };
  }
  const i = resto.search(/\s+#/);
  return i < 0
    ? { valor: resto.trim(), sufixo: "", aberta: false }
    : { valor: resto.slice(0, i).trim(), sufixo: resto.slice(i).trimEnd(), aberta: false };
}

// As variáveis do texto, ativas e comentadas, com as linhas que ocupam e o comentário colado acima.
function ler(texto) {
  const linhas = texto.split("\n");
  const vars = [];
  let notas = [];
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i].replace(/\r$/, "");
    const ativa = linha.match(VARIAVEL);
    const m = ativa ?? linha.match(COMENTADA);
    const partes = m && separar(m[4]);
    // Comentário em prosa também pode começar por "NOME=valor": o que o denuncia é a pontuação.
    if (m && (ativa || /^["']/.test(partes.valor) || !(/\s/.test(partes.valor) && /[;,.:](\s|$)/.test(partes.valor)))) {
      const v = { nome: m[2], prefixo: m[1], igual: m[3], ...partes, comentada: !ativa, ini: i, fim: i, ajuda: ajudaDe(notas, partes.sufixo) };
      if (ativa && partes.aberta) {
        for (let j = i + 1; j < linhas.length; j++) {
          const junto = linhas.slice(i + 1, j + 1).reduce((t, l) => `${t}\n${l}`, m[4].trimStart());
          if (!FECHADA[junto[0]].test(junto)) continue;
          Object.assign(v, { valor: junto.trimEnd(), fim: j, aberta: false });
          break;
        }
      }
      vars.push(v);
      notas = [];
      i = v.fim;
    } else if (/^\s*#/.test(linha)) notas.push(linha.replace(/^\s*#+\s?/, "").trim());
    else notas = [];
  }
  return { linhas, vars };
}

// Junta as linhas do comentário num parágrafo; item de lista começa linha nova, e régua sai.
function ajudaDe(notas, sufixo) {
  return [...notas, sufixo.replace(/^\s*#\s?/, "").trim()].filter((l) => /[\p{L}\p{N}]/u.test(l))
    .reduce((t, l) => (t ? t + (/^([-*•]|\d+[.)])\s/.test(l) ? "\n" : " ") + l : l), "");
}

const ativaDe = (vars, nome) => vars.findLast((v) => !v.comentada && v.nome === nome);

// As variáveis do example, uma por nome: a ativa vence a comentada, na posição da primeira.
function modelo(exemplo) {
  const nomes = new Map();
  for (const v of ler(exemplo).vars) nomes.set(v.nome, [...(nomes.get(v.nome) ?? []), v]);
  return [...nomes].map(([nome, vs]) => {
    const v = vs.find((x) => !x.comentada) ?? vs.find((x) => x.valor) ?? vs[0];
    return { nome, sugestao: v.valor, opcional: v.comentada, ajuda: v.ajuda || (vs.find((x) => x.ajuda)?.ajuda ?? "") };
  });
}

/** Os campos do formulário: os do example e, à parte, o que só existe no .env. `valor` é null quando
 *  a variável não está no .env. Sem .env (null), os valores são os do example. */
export function montar(exemplo, env) {
  const { vars } = ler(env ?? exemplo);
  const campo = (c) => {
    const v = ativaDe(vars, c.nome);
    const valor = v ? v.valor : null;
    const segredo = SENHA_NA_URL.test(valor ?? "") || (SEGREDO.test(c.nome) && !NAO_SEGREDO.test(c.nome));
    return { ...c, valor, segredo, multilinha: Boolean(v && v.fim > v.ini) };
  };
  const campos = modelo(exemplo).map(campo);
  const doExemplo = new Set(campos.map((c) => c.nome));
  const extras = [...new Set(vars.filter((v) => !v.comentada && !doExemplo.has(v.nome)).map((v) => v.nome))]
    .map((nome) => campo({ nome, sugestao: "", opcional: false, ajuda: ativaDe(vars, nome).ajuda }));
  return { campos, extras };
}

/** Por que o valor não pode ser gravado, ou null. */
export function erroDe(valor) {
  return separar(valor.trim()).aberta ? "As aspas não fecham." : null;
}

// O que vai para o arquivo: numa linha só, e com aspas quando o leitor cortaria o valor.
function escrever(valor) {
  const v = valor.trim();
  const linha = v.replace(/\r?\n/g, "\\n");
  if (/^["']/.test(v)) return linha;
  if (linha !== v) return `"${linha}"`;
  if (!/\s#/.test(v)) return v;
  return v.includes("'") ? `"${v.replace(/(["\\])/g, "\\$1")}"` : `'${v}'`;
}

/** O texto do .env com as mudanças ({ NOME: valor }), mexendo só nas linhas delas. Esvaziar uma
 *  opcional a comenta: vazia, ela seria lida como definida. Sem .env (null), parte do example. */
export function aplicar(exemplo, env, mudancas) {
  const doExemplo = modelo(exemplo);
  let texto = env ?? exemplo;
  for (const [nome, digitado] of Object.entries(mudancas)) {
    const { linhas, vars } = ler(texto);
    const cr = texto.includes("\r\n") ? "\r" : "";
    const novo = escrever(digitado);
    const ativa = ativaDe(vars, nome);
    const trocar = (v, valor) => {
      const fim = linhas[v.fim].endsWith("\r") ? "\r" : "";
      linhas.splice(v.ini, v.fim - v.ini + 1, `${v.prefixo}${nome}${v.igual}${valor}${v.sufixo}${fim}`);
    };
    const inserir = (depois) => {
      const no = depois ? depois.fim + 1 : linhas.at(-1) === "" ? linhas.length - 1 : linhas.length;
      linhas.splice(no, 0, `${nome}=${novo}${cr}`);
    };
    if (ativa && !novo && doExemplo.find((c) => c.nome === nome)?.opcional) {
      for (const v of vars) if (v.nome === nome && !v.comentada) for (let i = v.ini; i <= v.fim; i++) linhas[i] = `# ${linhas[i]}`;
    } else if (ativa) trocar(ativa, novo);
    else if (novo) {
      const comentadas = vars.filter((v) => v.nome === nome);
      const igual = comentadas.find((v) => v.valor === novo);
      if (igual) trocar(igual, novo);
      else {
        const antes = doExemplo.slice(0, Math.max(0, doExemplo.findIndex((c) => c.nome === nome))).reverse();
        const anterior = antes.map((c) => vars.findLast((v) => v.nome === c.nome)).find(Boolean);
        inserir(comentadas.at(-1) ?? anterior);
      }
    }
    texto = linhas.join("\n");
  }
  return texto;
}

const pasta = (caminho) => caminho.slice(0, caminho.lastIndexOf("/"));

/** Dos caminhos achados, cada example com o seu .env. Os da pasta `aqui` vêm primeiro. */
export function pares(caminhos, aqui) {
  const achados = new Set(caminhos);
  const ordem = (p) => (pasta(p.exemplo) === aqui ? 0 : p.exemplo.split("/").length);
  return caminhos
    .map((exemplo) => ({ exemplo, env: exemplo.replace(/\.(example|exemplo)$/, "") }))
    .filter((p) => p.env !== p.exemplo && /\.env(\.[^/]+)?$/.test(p.env))
    .map((p) => ({ ...p, existe: achados.has(p.env) }))
    .sort((a, b) => ordem(a) - ordem(b) || (a.exemplo < b.exemplo ? -1 : 1));
}
