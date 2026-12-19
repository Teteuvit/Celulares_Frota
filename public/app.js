import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { getFirestore, doc, getDoc, collection, onSnapshot, query, orderBy, limit, writeBatch, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import {
  CONTRATO, STATUS, dois, normFrota, normPlaca, placaValida, nomeLimpo, normCodigo, codigoValido, numCod, rotulo, dataBR,
  planejarImportacao, planejarFrotas, planejarAparelhos, entreguesDaFrota, pendencias, nomeAcao, validarMovimento, linhasExportacao, csv
} from "./logica.js";

const ADMIN = "matheuscarvalho@celulares.frota"; // o mesmo e-mail de admin() no firestore.rules
const DOMINIO = "@celulares.frota";              // quem digita só o usuário tem o restante completado

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const configurado = !!firebaseConfig.apiKey;
const app = configurado ? initializeApp(firebaseConfig) : null;
const auth = configurado ? getAuth(app) : null;
const db = configurado ? getFirestore(app) : null;

// estado lido do banco (atualiza sozinho)
// aparelhos e frotas são públicos (leitura sem login); nome de quem recebeu fica em "responsaveis", só para quem tem login
const E = { frotas: {}, aparelhos: {}, base: {}, resp: {}, historico: [], divergencias: [], email: "", perfil: "", nome: "", pronto: { frotas: false, aparelhos: false } };
let desligar = [];
const logado = () => !!E.perfil;
const podeEditar = () => E.perfil === "admin" || E.perfil === "editor";
const ehAdmin = () => E.perfil === "admin";
const CAMPOS_PUBLICOS = ["codigo", "status", "frota", "contrato", "atualizado", "ultimoRegistro"];

function aviso(texto) {
  const el = $("#aviso"); el.textContent = texto; el.classList.add("mostrar");
  clearTimeout(aviso.t); aviso.t = setTimeout(() => el.classList.remove("mostrar"), 3500);
}
function erroFirebase(e) {
  console.error(e);
  if (e?.code === "permission-denied") return "Sem permissão para essa ação (confira seu perfil e se as regras do Firestore foram publicadas).";
  return "Não foi possível gravar: " + (e?.message || e);
}

// ---------- login (opcional: sem login o site só mostra Aparelhos e Frotas) ----------
const abrirLogin = () => { $("#erro-login").hidden = true; $("#entrada").hidden = false; $("#usuario").focus(); };
$("#voltar").onclick = () => { $("#entrada").hidden = true; };
$("#sair").onclick = () => (logado() ? signOut(auth) : abrirLogin());
$("#login").onsubmit = async (e) => {
  e.preventDefault();
  const erro = $("#erro-login"); erro.hidden = true;
  const usuario = $("#usuario").value.trim().toLowerCase();
  $("#entrar").disabled = true;
  try { await signInWithEmailAndPassword(auth, usuario.includes("@") ? usuario : usuario + DOMINIO, $("#senha").value); $("#senha").value = ""; }
  catch (err) { erro.textContent = /invalid|wrong|not-found|credential/.test(err.code || "") ? "Usuário ou senha incorretos." : "Não foi possível entrar: " + (err.code || err.message); erro.hidden = false; }
  finally { $("#entrar").disabled = false; }
};

function ajustarMenu() {
  document.querySelectorAll("#menu [data-restrito]").forEach((b) => (b.hidden = !logado()));
  if (!logado() && (aba === "conferencia" || aba === "historico")) aba = "aparelhos";
  document.querySelectorAll("#menu button").forEach((x) => x.classList.toggle("ativo", x.dataset.aba === aba));
  $("#quem-logado").textContent = logado() ? `${E.email.replace(DOMINIO, "")} · ${{ admin: "Administrador", editor: "Editor", consulta: "Consulta" }[E.perfil]}` : "Visualização pública";
  $("#sair").textContent = logado() ? "Sair" : "Entrar";
}

if (configurado) onAuthStateChanged(auth, async (usuario) => {
  E.perfil = ""; E.email = usuario?.email || ""; E.nome = "";
  if (usuario) {
    try {
      if (E.email === ADMIN) E.perfil = "admin";
      else {
        const s = await getDoc(doc(db, "usuarios", E.email));
        if (!s.exists() || !["editor", "consulta"].includes(s.data().perfil)) throw new Error("sem perfil");
        E.perfil = s.data().perfil; E.nome = s.data().nome || "";
      }
      $("#entrada").hidden = true;
    } catch (err) {
      const erro = $("#erro-login");
      erro.textContent = `O usuário ${E.email} ainda não tem perfil liberado. Peça ao administrador.`; erro.hidden = false;
      await signOut(auth); return;
    }
  }
  ajustarMenu();
  ouvir();
});
else $("#tela").innerHTML = '<div class="erro">O site ainda não foi ligado ao Firebase (firebase-config.js vazio).</div>';

// junta o aparelho público com o nome de quem recebeu (quando há login)
function juntar() {
  E.aparelhos = {};
  for (const [c, a] of Object.entries(E.base)) E.aparelhos[c] = { ...a, recebedor: E.resp[c]?.recebedor || "" };
}

function ouvir() {
  desligar.forEach((f) => f()); desligar = [];
  E.resp = {}; E.historico = []; E.divergencias = []; E.pronto = { frotas: false, aparelhos: false };
  const falha = (e) => { console.error(e); $("#tela").innerHTML = `<div class="erro">${esc(erroFirebase(e))}</div>`; };
  desligar.push(onSnapshot(collection(db, "frotas"), (s) => { E.frotas = {}; s.forEach((d) => (E.frotas[d.id] = d.data())); E.pronto.frotas = true; desenhar(); }, falha));
  desligar.push(onSnapshot(collection(db, "aparelhos"), (s) => { E.base = {}; s.forEach((d) => (E.base[d.id] = d.data())); juntar(); E.pronto.aparelhos = true; desenhar(); migrar(); }, falha));
  if (!logado()) return;
  desligar.push(onSnapshot(collection(db, "responsaveis"), (s) => { E.resp = {}; s.forEach((d) => (E.resp[d.id] = d.data())); juntar(); desenhar(); }, falha));
  desligar.push(onSnapshot(query(collection(db, "historico"), orderBy("quando", "desc"), limit(500)), (s) => { E.historico = s.docs.map((d) => d.data()); desenhar(); }, falha));
  desligar.push(onSnapshot(collection(db, "divergencias"), (s) => { E.divergencias = s.docs.map((d) => ({ id: d.id, ...d.data() })); desenhar(); }, falha));
}

// aparelhos gravados pela primeira versão guardavam o nome no documento público: o administrador move para "responsaveis"
let migrando = false;
async function migrar() {
  if (!ehAdmin() || migrando) return;
  const velhos = Object.values(E.base).filter((a) => Object.keys(a).some((k) => !CAMPOS_PUBLICOS.includes(k)));
  if (!velhos.length) return;
  migrando = true;
  try {
    for (let i = 0; i < velhos.length; i += 5) {
      const b = writeBatch(db), agora = serverTimestamp();
      velhos.slice(i, i + 5).forEach((a) => {
        const id = idRegistro(a.codigo);
        b.set(doc(db, "historico", id), { quando: agora, codigo: a.codigo, acao: "Ajuste de privacidade", de: "", para: rotulo(a.status, a.frota), obs: "Nome de quem recebeu passou para área restrita.", recebedor: a.recebedor || "", quem: "Sistema", email: E.email });
        b.set(doc(db, "responsaveis", a.codigo), { recebedor: a.recebedor || "", atualizado: agora, atualizadoPor: E.email });
        b.set(doc(db, "aparelhos", a.codigo), { codigo: a.codigo, status: a.status, frota: a.frota || "", contrato: a.contrato || CONTRATO, atualizado: agora, ultimoRegistro: id });
      });
      await b.commit();
    }
  } catch (e) { aviso(erroFirebase(e)); }
  finally { migrando = false; }
}

// ---------- caixa de diálogo ----------
function caixa(titulo, html, okTexto, aoAbrir, aoSalvar, soFechar) {
  $("#cxTitulo").textContent = titulo;
  $("#cxCorpo").innerHTML = html;
  $("#cxOk").textContent = okTexto;
  $("#cxCancelar").hidden = !!soFechar;
  const dlg = $("#caixa");
  $("#form").onsubmit = async (e) => {
    if (e.submitter?.value !== "ok" || soFechar) return;
    e.preventDefault();
    const mostrar = (t) => { let el = $("#cxErro"); if (!el) { el = document.createElement("div"); el.id = "cxErro"; el.className = "erro"; $("#cxCorpo").appendChild(el); } el.textContent = t; };
    const ok = $("#cxOk"); ok.disabled = true;
    try { const erro = await aoSalvar(); if (erro) mostrar(erro); else dlg.close(); }
    catch (err) { mostrar(erroFirebase(err)); }
    finally { ok.disabled = false; }
  };
  dlg.showModal();
  aoAbrir && aoAbrir();
}

// ---------- telas ----------
let aba = "aparelhos", filtro = "todos", busca = "", filtroFrota = "todas", buscaHist = "";
document.querySelectorAll("#menu button").forEach((b) => (b.onclick = () => irPara(b.dataset.aba)));
function irPara(nova) { aba = nova; ajustarMenu(); desenhar(); }

function desenhar() {
  if (!E.pronto.frotas || !E.pronto.aparelhos) { $("#tela").innerHTML = '<p class="fraco">Carregando…</p>'; return; }
  // mantém o cursor na busca quando a tela é redesenhada
  const foco = document.activeElement?.id, pos = document.activeElement?.selectionStart;
  ({ aparelhos: telaAparelhos, frotas: telaFrotas, conferencia: telaConferencia, historico: telaHistorico })[aba]();
  if (foco && $("#" + foco) && $("#tela").contains($("#" + foco))) { const n = $("#" + foco); n.focus(); try { n.setSelectionRange(pos, pos); } catch {} }
}

const ordenados = () => Object.values(E.aparelhos).sort((a, b) => numCod(a.codigo) - numCod(b.codigo));
const selo = (s) => `<span class="selo s-${s}">${STATUS[s]}</span>`;
const placaDe = (n) => (E.frotas[n]?.placa ? `<span class="placa">${esc(E.frotas[n].placa)}</span>` : '<span class="fraco">—</span>');

function telaAparelhos() {
  const todos = ordenados();
  const conta = (s) => todos.filter((a) => a.status === s).length;
  const semCel = Object.values(E.frotas).filter((f) => f.ativa !== false && !entreguesDaFrota(E.aparelhos, f.numero).length).length;
  const q = busca.toLowerCase();
  const lista = todos.filter((a) => (filtro === "todos" || a.status === filtro) &&
    (!q || [a.codigo, a.frota, E.frotas[a.frota]?.placa, a.recebedor].join(" ").toLowerCase().includes(q)));
  $("#tela").innerHTML = `
    <div class="barra" style="justify-content:space-between"><div><h1>Aparelhos</h1><p class="sub" style="margin:0">${CONTRATO} · ${todos.length} aparelhos cadastrados</p></div>
      <div class="barra" style="margin:0">${logado() ? '<button class="btn" id="exportar">Exportar planilha</button>' : ""}${podeEditar() ? '<button class="btn" id="apQuantidade">Adicionar em quantidade</button><button class="btn principal" id="novo">+ Cadastrar aparelho</button>' : ""}</div></div>
    <div class="kpis" style="margin-top:14px">
      <button class="kpi" data-f="entregue"><b>${conta("entregue")}</b><span>Entregues às frotas</span></button>
      <button class="kpi" data-f="configurado"><b>${conta("configurado")}</b><span>Configurados (disponíveis)</span></button>
      <button class="kpi" data-f="manutencao"><b>${conta("manutencao") + conta("extraviado") + conta("indefinido")}</b><span>Manutenção / extraviados / sem local</span></button>
      <button class="kpi" id="kSem"><b>${semCel}</b><span>Frotas sem celular</span></button>
    </div>
    <div class="cartao">
      <div class="barra">
        <input id="busca" placeholder="Buscar código, frota, placa ou nome" value="${esc(busca)}">
        <div class="chips">${["todos", ...Object.keys(STATUS)].map((s) => `<button class="chip ${filtro === s ? "ativo" : ""}" data-f="${s}">${s === "todos" ? "Todos" : STATUS[s].split(" (")[0]}</button>`).join("")}</div>
      </div>
      <div style="overflow-x:auto"><table><thead><tr><th>Código</th><th>Frota</th><th>Placa</th>${logado() ? "<th>Entregue para</th>" : ""}<th>Situação</th><th class="oculta-mobile">Atualizado</th><th></th></tr></thead><tbody>
      ${lista.map((a) => `<tr>
        <td class="cod">${esc(a.codigo)}</td>
        <td>${a.frota ? `<b>${esc(a.frota)}</b>${a.status !== "entregue" ? ' <span class="fraco">(reservado)</span>' : ""}` : '<span class="fraco">—</span>'}</td>
        <td>${a.frota ? placaDe(a.frota) : ""}</td>
        ${logado() ? `<td>${a.recebedor ? esc(a.recebedor) : '<span class="fraco">—</span>'}</td>` : ""}
        <td>${selo(a.status)}</td>
        <td class="oculta-mobile fraco">${dataBR(a.atualizado)}</td>
        <td style="text-align:right;white-space:nowrap">${podeEditar() ? `<button class="btn peq" data-mov="${esc(a.codigo)}">Movimentar</button> ` : ""}${logado() ? `<button class="btn peq" data-hist="${esc(a.codigo)}">Histórico</button>` : ""}</td>
      </tr>`).join("") || `<tr><td colspan="7" class="vazio">${todos.length ? "Nenhum aparelho encontrado." : "Nenhum aparelho cadastrado ainda." + (ehAdmin() ? " Use Frotas → Importar planilhas." : "")}</td></tr>`}
      </tbody></table></div>
    </div>`;
  $("#busca").oninput = (e) => { busca = e.target.value; desenhar(); };
  document.querySelectorAll("[data-f]").forEach((x) => (x.onclick = () => { filtro = x.dataset.f; desenhar(); }));
  $("#kSem").onclick = () => { filtroFrota = "sem"; irPara("frotas"); };
  document.querySelectorAll("[data-mov]").forEach((x) => (x.onclick = () => movimentar(x.dataset.mov)));
  document.querySelectorAll("[data-hist]").forEach((x) => (x.onclick = () => verHistorico(x.dataset.hist)));
  $("#novo") && ($("#novo").onclick = cadastrar);
  $("#apQuantidade") && ($("#apQuantidade").onclick = aparelhosEmQuantidade);
  $("#exportar") && ($("#exportar").onclick = exportar);
}

// ---------- gravação ----------
const idRegistro = (codigo) => `${codigo}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
const lembrarNome = (n) => localStorage.setItem("celulares-quem", n);
const nomeSalvo = () => localStorage.getItem("celulares-quem") || E.nome || "";

// grava aparelho + registro no histórico (+ frota nova e recolhimento dos outros aparelhos da frota) de uma vez
async function gravar({ codigo, antes, depois, obs, quem, recolher, destino = "configurado" }) {
  const b = writeBatch(db);
  const agora = serverTimestamp();
  if (depois.frota && !E.frotas[depois.frota])
    b.set(doc(db, "frotas", depois.frota), { numero: depois.frota, placa: "", contrato: CONTRATO, ativa: true });
  const registrar = (cod, acao, de, para, obsR, recebedor) => {
    const id = idRegistro(cod);
    b.set(doc(db, "historico", id), { quando: agora, codigo: cod, acao, de, para, obs: obsR || "", recebedor: recebedor || "", quem, email: E.email });
    return id;
  };
  if (recolher && depois.status === "entregue")
    entreguesDaFrota(E.aparelhos, depois.frota).filter((a) => a.codigo !== codigo).forEach((a) => {
      const id = registrar(a.codigo, "Recolhido (troca)", rotulo(a.status, a.frota) + (a.recebedor ? ` (com ${a.recebedor})` : ""), rotulo(destino, ""), `Substituído por ${codigo} na frota ${depois.frota}.${obs ? " " + obs : ""}`, "");
      b.set(doc(db, "responsaveis", a.codigo), { recebedor: "", atualizado: agora, atualizadoPor: E.email });
      b.set(doc(db, "aparelhos", a.codigo), { codigo: a.codigo, status: destino, frota: "", contrato: a.contrato || CONTRATO, atualizado: agora, ultimoRegistro: id });
    });
  const de = antes ? rotulo(antes.status, antes.frota) + (antes.recebedor ? ` (com ${antes.recebedor})` : "") : "";
  const id = registrar(codigo, nomeAcao(antes, depois), de, rotulo(depois.status, depois.frota), obs, depois.recebedor);
  b.set(doc(db, "responsaveis", codigo), { recebedor: depois.recebedor || "", atualizado: agora, atualizadoPor: E.email });
  b.set(doc(db, "aparelhos", codigo), { codigo, status: depois.status, frota: depois.frota, contrato: antes?.contrato || CONTRATO, atualizado: agora, ultimoRegistro: id });
  await b.commit();
}

const opcoesFrotas = () => `<datalist id="lfrotas">${Object.values(E.frotas).filter((f) => f.ativa !== false).map((f) => `<option value="${esc(f.numero)}">${esc(f.placa || "")}</option>`).join("")}</datalist>`;
const campoQuem = () => `<label class="campo">Quem está entregando / registrando<input id="fQuem" required value="${esc(nomeSalvo())}" placeholder="Seu nome"></label>`;
const campoPara = (v) => `<label class="campo" id="lPara">Entregue para (quem recebeu o aparelho)<input id="fPara" value="${esc(v || "")}" placeholder="Nome do motorista ou responsável"></label>`;
const proximoCodigo = () => "PBCEL-" + dois(Math.max(0, ...Object.keys(E.aparelhos).map(numCod)) + 1);

function avisoFrota(codigoAtual) {
  const frota = normFrota($("#fFrota").value);
  const outros = frota ? entreguesDaFrota(E.aparelhos, frota).filter((a) => a.codigo !== codigoAtual) : [];
  const nova = frota && !E.frotas[frota];
  $("#fAviso").innerHTML =
    (outros.length ? `<div class="aviso">A frota <b>${esc(frota)}</b> já está com <b>${outros.map((a) => a.codigo).join(", ")}</b>.
      <label style="display:flex;gap:8px;margin-top:6px;font-weight:600"><input type="checkbox" id="fRecolher" checked style="width:auto"> Recolher ${outros.length > 1 ? "esses aparelhos" : "esse aparelho"} da frota</label>
      <label class="campo" style="margin-top:6px">O que fazer com ${outros.length > 1 ? "eles" : "ele"}?<select id="fDestino">
        <option value="configurado">Configurado (disponível)</option>
        <option value="indefinido">Sem localização definida</option>
        <option value="manutencao">Em manutenção</option>
        <option value="extraviado">Extraviado / roubado</option></select></label>
      <span class="fraco">Sua observação abaixo também é gravada no histórico ${outros.length > 1 ? "deles" : "dele"}. Desmarque só se a frota realmente usa dois celulares.</span></div>` : "") +
    (nova ? `<div class="aviso">A frota <b>${esc(frota)}</b> não está cadastrada. Ela será criada ao salvar (confira o número).</div>` : "");
}

function cadastrar() {
  caixa("Cadastrar aparelho", `
    <div class="grade">
      <label class="campo">Código do aparelho<input id="fCod" required value="${proximoCodigo()}"></label>
      <label class="campo">Situação<select id="fSt">${["configurado", "entregue"].map((s) => `<option value="${s}">${STATUS[s]}</option>`).join("")}</select></label>
    </div>
    <label class="campo">Frota <span style="font-weight:400">(obrigatória se entregue; opcional para reservar)</span><input id="fFrota" list="lfrotas" placeholder="Ex.: 152 ou AL01">${opcoesFrotas()}</label>
    <div id="fAviso"></div>
    ${campoPara("")}
    <label class="campo">Observação<textarea id="fObs" rows="2" placeholder="Ex.: motivo da troca, número do B.O., quem autorizou"></textarea></label>
    ${campoQuem()}`, "Cadastrar",
    () => {
      const ajustar = () => { $("#lPara").hidden = $("#fSt").value !== "entregue"; avisoFrota(null); };
      $("#fSt").onchange = ajustar; $("#fFrota").oninput = ajustar; ajustar();
    },
    async () => {
      const codigo = normCodigo($("#fCod").value), status = $("#fSt").value, frota = normFrota($("#fFrota").value);
      if (!codigoValido(codigo)) return "Código inválido. Use o formato PBCEL-62.";
      if (E.aparelhos[codigo]) return `O código ${codigo} já está cadastrado (${rotulo(E.aparelhos[codigo].status, E.aparelhos[codigo].frota)}). Cada código só pode existir uma vez.`;
      const recebedor = status === "entregue" ? nomeLimpo($("#fPara").value) : "";
      const erro = validarMovimento({ status, frota, recebedor, obs: $("#fObs").value }, null, E.frotas);
      if (erro) return erro;
      const quem = nomeLimpo($("#fQuem").value); lembrarNome(quem);
      await gravar({ codigo, antes: null, depois: { status, frota, recebedor }, obs: nomeLimpo($("#fObs").value), quem, recolher: $("#fRecolher")?.checked, destino: $("#fDestino")?.value || "configurado" });
      aviso(`${codigo} cadastrado.`);
    });
}

function movimentar(codigo) {
  const a = E.aparelhos[codigo];
  caixa(`Movimentar ${codigo}`, `
    <div class="fraco">Agora: ${selo(a.status)} ${a.frota ? `frota <b>${esc(a.frota)}</b>` : ""}${a.recebedor ? ` · com <b>${esc(a.recebedor)}</b>` : ""}</div>
    <div class="grade">
      <label class="campo">Nova situação<select id="fSt">${Object.keys(STATUS).map((s) => `<option value="${s}" ${s === a.status ? "selected" : ""}>${STATUS[s]}</option>`).join("")}</select></label>
      <label class="campo" id="lFrota">Frota<input id="fFrota" list="lfrotas" value="${esc(a.frota)}">${opcoesFrotas()}</label>
    </div>
    <div id="fAviso"></div>
    ${campoPara(a.status === "entregue" ? a.recebedor : "")}
    <label class="campo">Observação<textarea id="fObs" rows="2" placeholder="Ex.: tela quebrada, troca de motorista, B.O. nº..."></textarea></label>
    ${campoQuem()}`, "Salvar",
    () => {
      const ajustar = () => {
        const st = $("#fSt").value, usa = st === "entregue" || st === "configurado";
        $("#lFrota").hidden = !usa; $("#lPara").hidden = st !== "entregue";
        if (st === "entregue") avisoFrota(codigo); else $("#fAviso").innerHTML = "";
      };
      $("#fSt").onchange = () => { if ($("#fSt").value === "configurado" && a.status === "entregue") $("#fFrota").value = ""; ajustar(); };
      $("#fFrota").oninput = ajustar; ajustar();
    },
    async () => {
      const status = $("#fSt").value;
      const frota = status === "entregue" || status === "configurado" ? normFrota($("#fFrota").value) : "";
      const recebedor = status === "entregue" ? nomeLimpo($("#fPara").value) : "";
      const erro = validarMovimento({ status, frota, recebedor, obs: $("#fObs").value }, a, E.frotas);
      if (erro) return erro;
      const quem = nomeLimpo($("#fQuem").value); lembrarNome(quem);
      await gravar({ codigo, antes: a, depois: { status, frota, recebedor }, obs: nomeLimpo($("#fObs").value), quem, recolher: $("#fRecolher")?.checked, destino: $("#fDestino")?.value || "configurado" });
      aviso(`${codigo} atualizado.`);
    });
}

function itemHist(x) {
  return `<div class="hist"><b>${esc(x.acao)}</b> · <span class="cod">${esc(x.codigo)}</span><br>
    <span class="fraco">${x.quando ? dataBR(x.quando) : "agora"} · por ${esc(x.quem)}</span><br>
    ${x.de ? `${esc(x.de)} → ` : ""}${esc(x.para)}${x.recebedor ? `<br>Entregue para: <b>${esc(x.recebedor)}</b>` : ""}${x.obs ? `<br><i>${esc(x.obs)}</i>` : ""}</div>`;
}
function verHistorico(codigo) {
  const h = E.historico.filter((x) => x.codigo === codigo);
  caixa(`Histórico ${codigo}`, h.map(itemHist).join("") || '<p class="fraco">Sem registros.</p>', "Fechar", null, null, true);
}

// cola a lista copiada do Excel (FROTA e CÓDIGO, opcional o nome de quem recebeu) e cadastra tudo de uma vez
function aparelhosEmQuantidade() {
  const plano = () => planejarAparelhos($("#fLista").value, E.aparelhos, E.frotas);
  const bloco = (titulo, itens, classe) => itens.length ? `<div class="${classe}"><b>${titulo} (${itens.length}):</b> ${itens.map(esc).join(", ")}</div>` : "";
  caixa("Adicionar aparelhos em quantidade", `
    <div class="fraco">Copie no Excel as colunas <b>FROTA</b> e <b>CÓDIGO DO CELULAR</b> e cole abaixo. Pode incluir uma 3ª coluna com o <b>nome de quem recebeu</b>.
      Com frota vira <b>Entregue</b>; "A DEF." vira <b>Configurado</b> sem frota; "ESTÁ SEM CELULAR" é ignorado. Aparelhos já cadastrados não são alterados (use Movimentar).</div>
    <textarea id="fLista" rows="12" placeholder="208&#9;PBCEL-01&#10;204&#9;PBCEL-03&#10;A DEF.&#9;PBCEL-34" style="font-family:Consolas,monospace"></textarea>
    <div id="fPrevia"></div>
    ${campoQuem()}`, "Adicionar",
    () => {
      const previa = () => {
        if (!$("#fLista").value.trim()) { $("#fPrevia").innerHTML = ""; return; }
        const r = plano();
        const ent = r.gravar.filter((a) => a.status === "entregue");
        $("#fPrevia").innerHTML =
          `<div style="margin-bottom:6px">Vai cadastrar <b>${r.gravar.length}</b> aparelho(s): ${ent.length} entregue(s), ${r.gravar.length - ent.length} configurado(s).` +
          `${r.frotasNovas.length ? ` Frotas novas criadas: ${esc(r.frotasNovas.join(", "))}.` : ""} Já iguais: ${r.iguais.length}. Sem celular (ignoradas): ${r.semCelular.length}.</div>` +
          (ent.some((a) => !a.recebedor) ? `<div class="fraco" style="margin-bottom:6px">${ent.filter((a) => !a.recebedor).length} entregue(s) sem nome de quem recebeu: ficam na Conferência para completar.</div>` : "") +
          bloco("Já cadastrados com outra situação, não alterados", r.jaCadastrados.map((x) => `${x.codigo} (hoje: ${x.agora}; lista: ${x.lista})`), "aviso") +
          bloco("Código repetido na lista, valeu o primeiro", r.repetidos, "aviso") +
          bloco("Frota já tem celular entregue", r.frotaOcupada.map((x) => `${x.frota}: ${x.codigo} (já tem ${x.com.join(", ")})`), "aviso") +
          bloco("Frota com mais de um celular na lista", r.frotaDupla.map((x) => `${x.frota}: ${x.codigos.join(", ")}`), "aviso") +
          bloco("Linhas inválidas, ignoradas", r.invalidas, "erro");
      };
      $("#fLista").oninput = previa;
      $("#fLista").focus();
    },
    async () => {
      const r = plano();
      if (!r.gravar.length) return "Nada novo para cadastrar.";
      const quem = nomeLimpo($("#fQuem").value); lembrarNome(quem);
      if (r.frotasNovas.length) {
        const b = writeBatch(db);
        r.frotasNovas.forEach((n) => b.set(doc(db, "frotas", n), { numero: n, placa: "", contrato: CONTRATO, ativa: true }));
        await b.commit();
      }
      for (let i = 0; i < r.gravar.length; i += 6) {
        const b = writeBatch(db), agora = serverTimestamp();
        r.gravar.slice(i, i + 6).forEach((a) => {
          const id = idRegistro(a.codigo);
          b.set(doc(db, "historico", id), { quando: agora, codigo: a.codigo, acao: "Cadastro em quantidade", de: "", para: rotulo(a.status, a.frota), obs: "", recebedor: a.recebedor, quem, email: E.email });
          b.set(doc(db, "responsaveis", a.codigo), { recebedor: a.recebedor, atualizado: agora, atualizadoPor: E.email });
          b.set(doc(db, "aparelhos", a.codigo), { codigo: a.codigo, status: a.status, frota: a.frota, contrato: CONTRATO, atualizado: agora, ultimoRegistro: id });
        });
        await b.commit();
      }
      aviso(`${r.gravar.length} aparelho(s) cadastrado(s).`);
    });
}

// ---------- Frotas ----------
function telaFrotas() {
  const lista = Object.values(E.frotas).filter((f) => f.ativa !== false)
    .map((f) => ({ ...f, aps: entreguesDaFrota(E.aparelhos, f.numero), res: Object.values(E.aparelhos).filter((a) => a.frota === f.numero && a.status === "configurado") }))
    .filter((f) => filtroFrota === "todas" || (filtroFrota === "sem" ? !f.aps.length : f.aps.length))
    .sort((a, b) => (a.aps.length ? 1 : 0) - (b.aps.length ? 1 : 0) || a.numero.localeCompare(b.numero, "pt", { numeric: true }));
  const inativas = Object.values(E.frotas).filter((f) => f.ativa === false).length;
  $("#tela").innerHTML = `
    <div class="barra" style="justify-content:space-between"><div><h1>Frotas</h1><p class="sub" style="margin:0">A placa fica na frota; o aparelho aponta para a frota.${inativas ? ` ${inativas} inativa(s) oculta(s).` : ""}</p></div>
      <div class="barra" style="margin:0">${ehAdmin() ? '<button class="btn" id="importar">Importar planilhas</button>' : ""}${podeEditar() ? '<button class="btn" id="emQuantidade">Adicionar em quantidade</button><button class="btn principal" id="novaFrota">+ Nova frota</button>' : ""}</div></div>
    <div class="cartao" style="margin-top:14px">
      <div class="chips" style="margin-bottom:12px">${[["todas", "Todas"], ["sem", "Sem celular"], ["com", "Com celular"]].map(([k, t]) => `<button class="chip ${filtroFrota === k ? "ativo" : ""}" data-ff="${k}">${t}</button>`).join("")}</div>
      <div style="overflow-x:auto"><table><thead><tr><th>Frota</th><th>Placa</th><th>Celular</th><th></th></tr></thead><tbody>
      ${lista.map((f) => `<tr><td><b>${esc(f.numero)}</b></td><td>${placaDe(f.numero)}</td>
        <td>${f.aps.map((a) => `<span class="cod">${a.codigo}</span>${logado() && a.recebedor ? ` <span class="fraco">(${esc(a.recebedor)})</span>` : ""}`).join(", ") || '<span class="selo s-extraviado">Sem celular</span>'}${f.res.length ? ` <span class="fraco">(reservado: ${f.res.map((a) => a.codigo).join(", ")})</span>` : ""}</td>
        <td style="text-align:right">${podeEditar() ? `<button class="btn peq" data-ed="${esc(f.numero)}">Editar</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="4" class="vazio">Nenhuma frota.</td></tr>'}
      </tbody></table></div></div>`;
  document.querySelectorAll("[data-ff]").forEach((x) => (x.onclick = () => { filtroFrota = x.dataset.ff; desenhar(); }));
  document.querySelectorAll("[data-ed]").forEach((x) => (x.onclick = () => editarFrota(x.dataset.ed)));
  $("#novaFrota") && ($("#novaFrota").onclick = () => editarFrota(null));
  $("#importar") && ($("#importar").onclick = importar);
  $("#emQuantidade") && ($("#emQuantidade").onclick = adicionarEmQuantidade);
}

// cola a lista copiada do Excel (FROTA e PLACA) e grava tudo de uma vez
function adicionarEmQuantidade() {
  const plano = () => planejarFrotas($("#fLista").value, E.frotas, $("#fSubstituir").checked);
  const lista = (titulo, itens, classe) => itens.length ? `<div class="${classe}"><b>${titulo} (${itens.length}):</b> ${itens.map(esc).join(", ")}</div>` : "";
  caixa("Adicionar frotas em quantidade", `
    <div class="fraco">Copie no Excel as colunas <b>FROTA</b> e <b>PLACA</b> e cole abaixo, uma frota por linha. Frota sem placa também é aceita.</div>
    <textarea id="fLista" rows="12" placeholder="152&#9;ABC1D23&#10;154&#9;DEF4G56&#10;AL-01&#9;GHI7J89" style="font-family:Consolas,monospace"></textarea>
    <label style="display:flex;gap:8px;font-weight:600"><input type="checkbox" id="fSubstituir" style="width:auto"> Substituir placas diferentes das já cadastradas</label>
    <div id="fPrevia"></div>`, "Adicionar",
    () => {
      const previa = () => {
        if (!$("#fLista").value.trim()) { $("#fPrevia").innerHTML = ""; return; }
        const r = plano();
        $("#fPrevia").innerHTML =
          `<div style="margin-bottom:6px">Vai gravar: <b>${r.novas.length}</b> frota(s) nova(s) e <b>${r.atualizadas.length}</b> placa(s) atualizada(s). Já iguais: ${r.iguais.length}.</div>` +
          lista("Placa diferente da cadastrada, não será alterada (marque \"Substituir\" para trocar)", r.conflitos.map((c) => `${c.numero}: ${c.atual} → ${c.nova}`), "aviso") +
          lista("Placa já usada por outra frota, ignorada", r.placaEmUso.map((c) => `${c.numero} (${c.placa} é da ${c.dona})`), "aviso") +
          lista("Repetidas na lista, valeu a primeira", r.repetidas, "aviso") +
          lista("Linhas inválidas, ignoradas", r.invalidas, "erro");
      };
      $("#fLista").oninput = previa; $("#fSubstituir").onchange = previa;
      $("#fLista").focus();
    },
    async () => {
      const r = plano();
      if (!r.gravar.length) return "Nada novo para gravar.";
      const porLote = ehAdmin() ? 400 : 15;
      for (let i = 0; i < r.gravar.length; i += porLote) {
        const b = writeBatch(db);
        r.gravar.slice(i, i + porLote).forEach((f) => b.set(doc(db, "frotas", f.numero), {
          ...(E.frotas[f.numero] || { contrato: CONTRATO }), numero: f.numero, placa: f.placa, ativa: true
        }));
        await b.commit();
      }
      aviso(`${r.novas.length} frota(s) adicionada(s), ${r.atualizadas.length} atualizada(s).`);
    });
}

function editarFrota(numero) {
  const f = numero ? E.frotas[numero] : { numero: "", placa: "" };
  caixa(numero ? `Frota ${numero}` : "Nova frota", `
    <div class="grade"><label class="campo">Número da frota<input id="fNum" required value="${esc(f.numero)}" ${numero ? "readonly" : ""}></label>
    <label class="campo">Placa do cavalo<input id="fPlaca" value="${esc(f.placa)}" placeholder="ABC1D23" maxlength="8"></label></div>
    ${numero ? `<label style="display:flex;gap:8px;font-weight:600"><input type="checkbox" id="fInativa" style="width:auto"> Inativar frota (saiu da operação)</label>` : ""}`, "Salvar", null,
    async () => {
      const n = normFrota($("#fNum").value), placa = normPlaca($("#fPlaca").value);
      if (!/^[A-Z0-9]{1,10}$/.test(n)) return "Número de frota inválido.";
      if (!numero && E.frotas[n]) return `A frota ${n} já existe.`;
      if (placa && !placaValida(placa)) return "Placa inválida. Use o formato ABC1234 ou ABC1D23.";
      const dona = placa && Object.values(E.frotas).find((x) => x.placa === placa && x.numero !== n && x.ativa !== false);
      if (dona) return `A placa ${placa} já está na frota ${dona.numero}.`;
      const inativar = $("#fInativa")?.checked;
      if (inativar && entreguesDaFrota(E.aparelhos, n).length) return "Recolha o celular desta frota antes de inativá-la.";
      const b = writeBatch(db);
      b.set(doc(db, "frotas", n), { ...(E.frotas[n] || { contrato: CONTRATO }), numero: n, placa, ativa: !inativar });
      await b.commit();
      aviso(`Frota ${n} salva.`);
    });
}

// ---------- importação inicial (admin) ----------
function importar() {
  caixa("Importar planilhas", `
    <div class="fraco">Escolha os arquivos (ou cole o conteúdo copiado do Excel). Nada que já está no sistema é sobrescrito: diferenças viram divergências na Conferência.</div>
    <label class="campo">Relação de frotas (FROTA, PLACA) <input type="file" id="arqFrotas" accept=".txt,.csv,.tsv"></label>
    <textarea id="txFrotas" rows="4" placeholder="152&#9;ABC1D23"></textarea>
    <label class="campo">Celulares (FROTA, CÓDIGO, STATUS, PLACA) <input type="file" id="arqAparelhos" accept=".txt,.csv,.tsv"></label>
    <textarea id="txAparelhos" rows="4" placeholder="208&#9;PBCEL-01&#9;ENTREGUE"></textarea>
    <div id="previa" class="fraco"></div>
    ${campoQuem()}`, "Importar",
    () => {
      const ler = (arq, alvo) => ($(arq).onchange = async (e) => { const f = e.target.files[0]; if (f) { $(alvo).value = await f.text(); previa(); } });
      ler("#arqFrotas", "#txFrotas"); ler("#arqAparelhos", "#txAparelhos");
      const previa = () => {
        const p = planejar();
        $("#previa").innerHTML = `Vai gravar: <b>${p.frotas.length}</b> frota(s) nova(s)/atualizada(s), <b>${p.aparelhos.length}</b> aparelho(s), <b>${p.divergencias.length}</b> divergência(s).${p.invalidas.length ? ` Linhas ignoradas: ${esc(p.invalidas.join(", "))}.` : ""}`;
      };
      $("#txFrotas").oninput = previa; $("#txAparelhos").oninput = previa;
    },
    async () => {
      const p = planejar();
      if (!p.frotas.length && !p.aparelhos.length && !p.divergencias.length) return "Nada novo para importar.";
      const quem = nomeLimpo($("#fQuem").value); lembrarNome(quem);
      const relacao = new Set(p.relacao);
      const temRelacao = relacao.size > 0;
      // frotas: sem leitura extra nas regras, cabem muitas por vez
      for (let i = 0; i < p.frotas.length; i += 400) {
        const b = writeBatch(db);
        p.frotas.slice(i, i + 400).forEach((f) => b.set(doc(db, "frotas", f.numero), {
          ...(E.frotas[f.numero] || { contrato: CONTRATO, ativa: true }), numero: f.numero, placa: f.placa || "",
          ...(temRelacao ? { naRelacao: relacao.has(f.numero) } : {})
        }));
        await b.commit();
      }
      // aparelhos: cada um confere o próprio registro no histórico; poucos por lote para respeitar o limite das regras
      const agora = serverTimestamp();
      for (let i = 0; i < p.aparelhos.length; i += 6) {
        const b = writeBatch(db);
        p.aparelhos.slice(i, i + 6).forEach((a) => {
          const id = idRegistro(a.codigo);
          b.set(doc(db, "historico", id), { quando: agora, codigo: a.codigo, acao: "Importado da planilha", de: "", para: rotulo(a.status, a.frota), obs: "", recebedor: "", quem, email: E.email });
          b.set(doc(db, "aparelhos", a.codigo), { codigo: a.codigo, status: a.status, frota: a.frota, contrato: CONTRATO, atualizado: agora, ultimoRegistro: id });
        });
        await b.commit();
      }
      if (p.divergencias.length) {
        const b = writeBatch(db);
        p.divergencias.forEach((texto) => b.set(doc(collection(db, "divergencias")), { texto, criado: agora }));
        await b.commit();
      }
      aviso(`Importado: ${p.frotas.length} frota(s), ${p.aparelhos.length} aparelho(s).`);
    });
  function planejar() {
    return planejarImportacao({ textoFrotas: $("#txFrotas").value, textoAparelhos: $("#txAparelhos").value, frotasAtuais: E.frotas, aparelhosAtuais: E.aparelhos });
  }
}

// ---------- Conferência ----------
// cada lista fica recolhida; lembra quais o usuário abriu (a tela é redesenhada quando o banco muda)
const abertas = new Set();
function telaConferencia() {
  $("#tela").innerHTML = `<h1>Conferência</h1><p class="sub">O que precisa de atenção. Clique em um item para ver a lista. Some sozinho quando for resolvido.</p>` +
    pendencias(E).map((p) => `<details class="cartao pend" data-chave="${p.chave}" ${abertas.has(p.chave) ? "open" : ""}>
      <summary><h3 style="display:inline">${p.t}</h3> <span class="selo ${p.itens.length ? "s-manutencao" : "s-entregue"}">${p.itens.length || "ok"}</span></summary>
      <div class="fraco" style="margin-top:6px">${p.d}</div>
      ${p.itens.length ? `<ul>${p.itens.map((i) => typeof i === "string" ? `<li>${esc(i)}</li>` : `<li>${esc(i.texto)}${ehAdmin() ? ` <button class="link" data-resolver="${esc(i.id)}">Resolvido</button>` : ""}</li>`).join("")}</ul>` : '<div style="margin-top:6px;color:#166534;font-weight:600">Tudo certo.</div>'}</details>`).join("");
  document.querySelectorAll("details[data-chave]").forEach((d) => (d.ontoggle = () => (d.open ? abertas.add(d.dataset.chave) : abertas.delete(d.dataset.chave))));
  document.querySelectorAll("[data-resolver]").forEach((b) => (b.onclick = async () => {
    try { const w = writeBatch(db); w.delete(doc(db, "divergencias", b.dataset.resolver)); await w.commit(); }
    catch (e) { aviso(erroFirebase(e)); }
  }));
}

// ---------- Histórico ----------
function telaHistorico() {
  const q = buscaHist.toLowerCase();
  const h = E.historico.filter((x) => !q || [x.codigo, x.de, x.para, x.quem, x.obs, x.recebedor, x.email].join(" ").toLowerCase().includes(q)).slice(0, 300);
  $("#tela").innerHTML = `<h1>Histórico</h1><p class="sub">Toda entrega, troca e mudança fica registrada e não pode ser editada.</p>
    <div class="cartao"><div class="barra"><input id="bh" placeholder="Buscar código, frota ou pessoa" value="${esc(buscaHist)}"></div>${h.map(itemHist).join("") || '<p class="vazio">Nada encontrado.</p>'}</div>`;
  $("#bh").oninput = (e) => { buscaHist = e.target.value; desenhar(); };
}

// ---------- Exportar ----------
function exportar() {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv(linhasExportacao(E.frotas, E.aparelhos))], { type: "text/csv;charset=utf-8" }));
  const d = new Date();
  a.download = `celulares-frota-${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}.csv`;
  a.click();
}
