// Formulário do .env: um campo por variável do .env.example. Abre como diálogo (mod.open env), a
// partir da pasta do terminal em foco. O que vira campo e o que é gravado está em env.js.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { theme, settings, focused, spaces, props, exec, readTextFile, writeTextFile, closeOverlay, notify, checking } from "herdr";
import { montar, aplicar, pares, erroDe } from "./env.js";

// A pasta real, a raiz do repo (ou a própria pasta) e os arquivos .env* até 3 níveis dela. Na home
// não desce: o macOS pediria permissão para Documentos, Mesa etc.
const PROCURAR = `cd "$1" || exit 1
pwd -P
raiz=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
echo "$raiz"
niveis=3; [ "$raiz" = "$HOME" ] && niveis=1
find "$raiz" -mindepth 1 -maxdepth $niveis \\( -type d \\( -name '.*' -o -name node_modules -o -name venv -o -name dist \\) -prune \\) -o \\( ! -type d -name '*.env*' -print \\) 2>/dev/null
exit 0`;

const TECLAS = { tab: "env_proximo", "shift-tab": "env_anterior", "cmd-s": "env_salvar", "ctrl-s": "env_salvar", escape: "env_fechar" };

export default class Env extends View {
  init(_props, cx) {
    this.lista = null; // os pares example/.env achados
    this.cursor = 0;
    this.par = null; // o par aberto
    this.estados = new Map(); // nome da variável -> InputState
    this.campos = [];
    this.extras = [];
    this.visiveis = new Set(); // segredos revelados
    this.foco = null;
    this.erro = null;
    this.mudouNoDisco = false;
    this.confirmando = false; // Esc uma vez, com mudanças por salvar
    this.gravando = false;
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    const f = focused();
    const espaco = spaces().find((s) => s.id === f?.space);
    this.maquina = espaco?.machine ?? null;
    this.pasta = f?.cwd || espaco?.folder || "";
    if (checking()) return;
    // O campo de texto consome o Tab, e o app fecha o diálogo no Esc antes de o mod ver a tecla: a
    // ligação precisa estar tão fundo quanto o campo para vencer.
    cx.bind_keys(Object.entries(TECLAS).flatMap(([keystroke, action]) =>
      ["EditarEnv", "EditarEnv > Input"].map((context) => ({ keystroke, action, context }))));
    this.handle.focus();
    // O diálogo toma o teclado ao abrir; depois disso ele volta para o primeiro campo ou a lista.
    cx.timer.after(600, () => { if (!this.foco) (this.estados.values().next().value ?? this.handle).focus(); });
    cx.spawn((cx) => this.procurar(cx));
  }

  close() { this.soltar(); }

  soltar() {
    for (const s of this.estados.values()) s.release();
    this.estados = new Map();
  }

  async procurar(cx) {
    try {
      const r = await exec("sh", ["-c", PROCURAR, "sh", this.pasta], { on: this.maquina });
      const [aqui, raiz, ...achados] = r.stdout.split("\n").filter(Boolean);
      if (r.code !== 0 || !raiz) throw new Error(r.stderr.trim() || `não consegui abrir ${this.pasta}`);
      this.raiz = raiz;
      this.lista = pares(achados, aqui);
      if (this.lista.length === 1) await this.abrir(this.lista[0], cx);
    } catch (e) {
      this.lista = [];
      this.erro = String(e.message ?? e);
    }
    cx.notify();
  }

  // Lê o par do disco e monta os campos. `digitado` são as mudanças a manter ({ NOME: valor }).
  async abrir(par, cx, digitado = {}) {
    try {
      const [exemplo, env] = await Promise.all([par.exemplo, par.env].map((c) => readTextFile(c, { on: this.maquina })));
      if (exemplo == null) throw new Error(`${this.curto(par.exemplo)} não existe mais.`);
      Object.assign(this, { par, exemplo, env, ...montar(exemplo, env), erro: null, mudouNoDisco: false, confirmando: false });
    } catch (e) {
      this.erro = String(e.message ?? e);
      return cx.notify();
    }
    this.soltar();
    for (const c of this.editaveis()) {
      const s = InputState.new({ value: digitado[c.nome] ?? c.valor ?? "", placeholder: c.sugestao });
      if (c.segredo && !this.visiveis.has(c.nome)) s.set_masked(true);
      s.on("change", (_e, cx) => { this.confirmando = false; this.erro = this.mudouNoDisco ? this.erro : null; cx.notify(); });
      s.on("submit", (_e, cx) => this.andar(1, cx));
      s.on("focus", (_e, cx) => { this.foco = c.nome; cx.notify(); });
      s.on("blur", (_e, cx) => { if (this.foco === c.nome) this.foco = null; cx.notify(); });
      this.estados.set(c.nome, s);
    }
    this.estados.values().next().value?.focus();
    cx.notify();
  }

  curto(caminho) { return caminho.startsWith(`${this.raiz}/`) ? caminho.slice(this.raiz.length + 1) : caminho; }
  linhas() { return [...this.campos, ...this.extras]; }
  editaveis() { return this.linhas().filter((c) => !c.multilinha); }
  texto(c) { return this.estados.get(c.nome).value(); }
  mudancas() {
    return Object.fromEntries(this.editaveis().filter((c) => this.texto(c).trim() !== (c.valor ?? "")).map((c) => [c.nome, this.texto(c)]));
  }

  focar(nome) {
    this.estados.get(nome)?.focus();
    const i = this.linhas().findIndex((c) => c.nome === nome);
    this.scroll.scroll_to_item(i < this.campos.length ? i : i + 1); // o título de "fora do example"
  }

  andar(passo, cx) {
    const nomes = [...this.estados.keys()];
    if (!nomes.length) return;
    const i = nomes.indexOf(this.foco);
    this.focar(nomes[(i < 0 ? 0 : i + passo + nomes.length) % nomes.length]);
    cx.notify();
  }

  salvar(cx) {
    if (!this.par || this.maquina || this.gravando) return;
    const mudancas = this.mudancas();
    if (this.env != null && !Object.keys(mudancas).length) return;
    const ruim = Object.keys(mudancas).find((n) => erroDe(mudancas[n]));
    if (ruim) {
      this.erro = `${ruim}: ${erroDe(mudancas[ruim])}`;
      this.focar(ruim);
      return cx.notify();
    }
    this.gravando = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const { env: caminho } = this.par;
      try {
        // Com o texto lido como esperado, o Herdr recusa a gravação se o arquivo mudou.
        await writeTextFile(caminho, aplicar(this.exemplo, this.env, mudancas), this.env);
        const n = Object.keys(mudancas).length;
        notify({ title: `${this.curto(caminho)} ${this.env == null ? "criado" : "salvo"}`, body: `${n} ${n === 1 ? "variável alterada" : "variáveis alteradas"}`, level: "success" });
        closeOverlay(props()?.overlay);
      } catch (e) {
        const agora = await readTextFile(caminho).catch(() => this.env);
        this.mudouNoDisco = agora !== this.env;
        this.erro = this.mudouNoDisco ? "O arquivo mudou no disco e nada foi gravado. Recarregar mantém o que você digitou." : String(e.message ?? e);
      }
      this.gravando = false;
      cx.notify();
    });
  }

  // Sair do formulário com mudanças pede um segundo pedido.
  sair(acao, cx) {
    if (this.par && !this.confirmando && Object.keys(this.mudancas()).length) this.confirmando = true;
    else acao();
    cx.notify();
  }
  fechar() { closeOverlay(props()?.overlay); }
  voltar() {
    this.soltar();
    Object.assign(this, { par: null, campos: [], extras: [], erro: null, mudouNoDisco: false, confirmando: false });
    this.visiveis.clear();
    this.handle.focus();
  }

  // As teclas da lista de arquivos.
  tecla(e, cx) {
    if (this.par || !this.lista?.length) return;
    if (e.key === "down") this.cursor = Math.min(this.lista.length - 1, this.cursor + 1);
    else if (e.key === "up") this.cursor = Math.max(0, this.cursor - 1);
    else if (e.key === "enter") cx.spawn((cx) => this.abrir(this.lista[this.cursor], cx));
    else return;
    this.scroll.scroll_to_item(this.cursor);
    cx.stop_propagation();
    cx.notify();
  }

  render() {
    const t = theme();
    return v_flex().id("env").key_context("EditarEnv").size_full().min_h(0).bg(t.popover).text_color(t.foreground).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.tecla(e, cx))
      .on_action("env_proximo", (_e, cx) => this.andar(1, cx))
      .on_action("env_anterior", (_e, cx) => this.andar(-1, cx))
      .on_action("env_salvar", (_e, cx) => this.salvar(cx))
      .on_action("env_fechar", (_e, cx) => this.sair(() => this.fechar(), cx))
      .child(this.cabecalho(t))
      .child(this.par ? this.formulario(t) : this.escolha(t))
      .when(Boolean(this.par), (el) => el.child(this.rodape(t)));
  }

  icone(t, id, nome, dica, acao) {
    return div().id(id).size(28).flex_none().flex().items_center().justify_center().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(dica).on_click((_e, cx) => acao(cx))
      .child(svg(`mods/env/${nome}.svg`).size(15).text_color(t.muted));
  }

  cabecalho(t) {
    const p = this.par;
    const detalhe = !p ? this.raiz ?? this.pasta
      : `${this.env == null ? "Ainda não existe: salvar cria a partir de" : "Campos de"} ${this.curto(p.exemplo)}`
        + (this.maquina ? ` · em ${this.maquina}, somente leitura` : "");
    return h_flex().w_full().px(16).py(11).gap(10).items_center().flex_none().border_b(1).border_color(t.border)
      .when(Boolean(p && this.lista.length > 1), (el) => el.child(this.icone(t, "voltar", "voltar", "Outros arquivos", (cx) => this.sair(() => this.voltar(), cx))))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(15).font_semibold().truncate().child(p ? this.curto(p.env) : "Editar .env"))
        .child(div().text_size(11.5).text_color(t.dim).truncate().child(detalhe)))
      .child(this.icone(t, "fechar", "fechar", "Fechar (Esc)", (cx) => this.sair(() => this.fechar(), cx)));
  }

  escolha(t) {
    const aviso = (texto, cor) => div().p(20).text_size(12.5).text_color(cor).child(texto);
    if (this.erro) return aviso(this.erro, t.blocked);
    if (!this.lista) return aviso("Procurando .env.example…", t.dim);
    if (!this.lista.length) return aviso(`Nenhum .env.example em ${this.raiz}.`, t.dim);
    return v_flex().id("lista").flex_1().min_h(0).p(8).overflow_y_scrollbar().track_scroll(this.scroll)
      .children(this.lista.map((p, i) => h_flex().id(`par-${i}`).flex_none().h(34).px(10).gap(10).items_center().rounded(7).cursor_pointer()
        .when(i === this.cursor, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.cursor = i; cx.spawn((cx) => this.abrir(p, cx)); })
        .child(div().flex_1().min_w(0).truncate().child(this.curto(p.env)))
        .when(!p.existe, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("ainda não existe")))));
  }

  formulario(t) {
    return v_flex().id("campos").flex_1().min_h(0).px(20).pb(16).overflow_y_scrollbar().track_scroll(this.scroll)
      .children(this.campos.map((c) => this.linha(c, t)))
      .when(this.extras.length > 0, (el) => el
        .child(div().flex_none().pt(22).text_size(11.5).font_semibold().text_color(t.dim).child(`Fora do ${this.par.exemplo.split("/").at(-1)}`))
        .children(this.extras.map((c) => this.linha(c, t))));
  }

  linha(c, t) {
    const mono = settings()?.font_family;
    const texto = c.multilinha ? "" : this.texto(c);
    const mudou = !c.multilinha && texto.trim() !== (c.valor ?? "");
    const marca = (el, dito, cor) => el.child(div().flex_none().text_size(11).text_color(cor).child(dito));
    const nome = h_flex().gap(8).items_center()
      .child(div().min_w(0).truncate().text_size(12.5).font_medium().when(Boolean(mono), (el) => el.font_family(mono)).child(c.nome))
      .when(c.opcional, (el) => marca(el, "opcional", t.dim))
      .when(c.valor == null && !c.opcional && !mudou, (el) => marca(el, "falta no .env", t.blocked))
      .when(mudou, (el) => marca(el, "alterada", t.accent));
    const controle = () => h_flex().w_full().gap(6).items_center()
      .child(Input.new(this.estados.get(c.nome)).flex_1().min_w(0).h(32).px(10).rounded(7).border_1()
        .border_color(this.foco === c.nome ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground)
        .when(Boolean(mono), (el) => el.font_family(mono)))
      .when(!texto && Boolean(c.sugestao), (el) => el.child(div().id(`usar-${c.nome}`).flex_none().px(8).py(5).rounded(7).cursor_pointer()
        .text_size(11.5).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Preencher com o valor do example")
        .on_click((_e, cx) => { this.estados.get(c.nome).set_value(c.sugestao); cx.notify(); }).child("Usar exemplo")))
      .when(c.segredo, (el) => {
        const aberto = this.visiveis.has(c.nome);
        return el.child(this.icone(t, `ver-${c.nome}`, aberto ? "ocultar" : "ver", aberto ? "Ocultar" : "Mostrar", (cx) => {
          if (!this.visiveis.delete(c.nome)) this.visiveis.add(c.nome);
          this.estados.get(c.nome).set_masked(!this.visiveis.has(c.nome));
          cx.notify();
        }));
      });
    return v_flex().id(`campo-${c.nome}`).w_full().flex_none().pt(14).gap(5)
      .child(nome)
      .child(c.multilinha ? div().text_size(12).text_color(t.dim).child("Valor em várias linhas: edite no arquivo.") : controle())
      .when(Boolean(c.ajuda), (el) => el.child(div().w_full().text_size(11.5).text_color(t.dim).whitespace_normal().child(c.ajuda)));
  }

  rodape(t) {
    const n = Object.keys(this.mudancas()).length;
    const pode = !this.gravando && (n > 0 || this.env == null);
    const [recado, cor] = this.confirmando ? ["Há mudanças não salvas. Repita para descartar.", t.blocked]
      : this.erro ? [this.erro, t.blocked]
      : [n ? `${n} ${n === 1 ? "variável alterada" : "variáveis alteradas"}` : "", t.dim];
    const botao = (id, dito, principal, acao) => h_flex().id(id).h(32).px(14).flex_none().items_center().rounded(8).border_1().cursor_pointer()
      .border_color(principal ? t.solid : t.input).bg(principal ? t.solid : t.raised).text_color(principal ? t.solid_foreground : t.foreground)
      .text_size(12.5).font_medium().hover((s) => s.opacity(0.88)).on_click((_e, cx) => acao(cx)).child(dito);
    return h_flex().w_full().px(16).py(11).gap(8).items_center().flex_none().border_t(1).border_color(t.border)
      .child(div().flex_1().min_w(0).text_size(12).text_color(cor).whitespace_normal().child(recado))
      .when(this.mudouNoDisco, (el) => el.child(botao("recarregar", "Recarregar", false, (cx) => {
        const digitado = this.mudancas();
        cx.spawn((cx) => this.abrir(this.par, cx, digitado));
      })))
      .child(botao("cancelar", "Cancelar", false, (cx) => this.sair(() => this.fechar(), cx)))
      .when(!this.maquina, (el) => el.child(botao("salvar", this.env == null ? "Criar" : "Salvar", true, (cx) => this.salvar(cx)).opacity(pode ? 1 : 0.5)));
  }
}
