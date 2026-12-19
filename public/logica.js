// Regras do negócio sem Firebase nem tela: pode ser testado com "npm test".

export const CONTRATO = "Operação Porto";
export const STATUS = {
  entregue: "Entregue",
  configurado: "Configurado (disponível)",
  manutencao: "Em manutenção",
  extraviado: "Extraviado / roubado",
  indefinido: "Sem localização definida",
  baixado: "Baixado (descartado)"
};

export const dois = (n) => String(n).padStart(2, "0");
// "AL-01" e "AL01" são a mesma frota
export const normFrota = (s) => String(s || "").toUpperCase().replace(/[\s\-]/g, "");
export const normPlaca = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export const placaValida = (p) => /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(p);
export const nomeLimpo = (s) => String(s || "").trim().replace(/\s+/g, " ");
export function normCodigo(s) {
  s = String(s || "").trim().toUpperCase().replace(/\s+/g, "");
  const m = s.match(/^(?:PBCEL-?)?(\d{1,3})$/);
  return m ? "PBCEL-" + dois(+m[1]) : s;
}
export const codigoValido = (c) => /^PBCEL-\d{2,3}$/.test(c);
export const numCod = (c) => +((String(c).match(/(\d+)$/) || [0, 0])[1]);
export const rotulo = (status, frota) => STATUS[status] + (frota ? ` — frota ${frota}` : "");

export function dataBR(valor) {
  if (!valor) return "";
  const d = valor.toDate ? valor.toDate() : new Date(valor);
  return `${dois(d.getDate())}/${dois(d.getMonth() + 1)}/${d.getFullYear()} ${dois(d.getHours())}:${dois(d.getMinutes())}`;
}

const linhas = (texto) => String(texto || "").split(/\r?\n/).map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim());

// relação colada da planilha: "FROTA<tab>PLACA" por linha (aceita também ; ou espaço)
export function lerFrotas(texto) {
  return linhas(texto)
    .map((l) => l.trim().split(/\t|;|\s{2,}|\s(?=\S+$)/))
    .filter((c) => !/^frota$/i.test(c[0].trim()))
    .map((c) => ({ numero: normFrota(c[0]), placa: normPlaca(c[1]) }));
}

// planilha de celulares: FROTA, CÓDIGO, STATUS, PLACA separados por TAB
export function lerAparelhos(texto) {
  return linhas(texto)
    .map((l) => l.split("\t").map((x) => (x || "").trim()))
    .filter((c) => !/^frota$/i.test(c[0]))
    .map(([fr, cod, st, pl]) => ({
      frota: /^A\s*DEF/i.test(fr) ? "" : normFrota(fr),
      codigo: /^PBCEL/i.test(cod || "") ? normCodigo(cod) : "",
      status: /CONFIG/i.test(st || "") ? "configurado" : "entregue",
      placa: normPlaca(pl)
    }));
}

// Monta o que gravar a partir das duas planilhas e do que já existe no banco.
// Nunca sobrescreve aparelho já cadastrado nem placa real diferente: isso vira divergência.
export function planejarImportacao({ textoFrotas = "", textoAparelhos = "", frotasAtuais = {}, aparelhosAtuais = {} }) {
  const frotas = {};          // numero -> {numero, placa}  (novas ou com placa preenchida agora)
  const aparelhos = [];       // {codigo, status, frota}
  const divergencias = [];
  const invalidas = [];
  const conhecida = (n) => frotas[n] || frotasAtuais[n];
  const relacao = new Set();

  for (const { numero, placa } of lerFrotas(textoFrotas)) {
    if (!numero || (placa && !placaValida(placa))) { invalidas.push(`${numero || "?"} ${placa}`); continue; }
    relacao.add(numero);
    const atual = conhecida(numero);
    if (!atual) frotas[numero] = { numero, placa };
    else if (!atual.placa && placa) frotas[numero] = { ...atual, numero, placa };
    else if (placa && atual.placa !== placa) divergencias.push(`Frota ${numero}: cadastrada com a placa ${atual.placa}, a relação traz ${placa}.`);
  }

  const vistos = {};
  for (const l of lerAparelhos(textoAparelhos)) {
    if (l.frota && l.placa) {
      const atual = conhecida(l.frota);
      if (!atual) frotas[l.frota] = { numero: l.frota, placa: placaValida(l.placa) ? l.placa : "" };
      else if (!atual.placa) frotas[l.frota] = { ...atual, numero: l.frota, placa: l.placa };
      else if (atual.placa !== l.placa) {
        const dona = Object.values({ ...frotasAtuais, ...frotas }).find((f) => f.placa === l.placa && f.numero !== l.frota);
        divergencias.push(relacao.has(l.frota) || frotasAtuais[l.frota]
          ? `Frota ${l.frota}: na planilha de celulares a placa é ${l.placa}, na relação de frotas é ${atual.placa}${dona ? ` (${l.placa} é da frota ${dona.numero})` : ""}.`
          : `Frota ${l.frota}: a planilha de celulares traz duas placas diferentes (${atual.placa} e ${l.placa}).`);
      }
    }
    if (l.frota && !conhecida(l.frota)) frotas[l.frota] = { numero: l.frota, placa: "" };
    if (!l.codigo) continue; // "ESTÁ SEM CELULAR" / "NÃO TEM"
    if (vistos[l.codigo] !== undefined) {
      divergencias.push(`${l.codigo} aparece duas vezes: frotas ${vistos[l.codigo] || "sem frota"} e ${l.frota || "sem frota"}. Ficou na ${vistos[l.codigo]}; a frota ${l.frota} ficou sem celular até corrigir.`);
      continue;
    }
    vistos[l.codigo] = l.frota;
    if (aparelhosAtuais[l.codigo]) continue; // já está no banco: não mexe
    aparelhos.push({ codigo: l.codigo, status: l.status, frota: l.frota });
  }
  return { frotas: Object.values(frotas), aparelhos, divergencias, invalidas, relacao: [...relacao] };
}

// ---------- pendências mostradas na Conferência ----------
export function entreguesDaFrota(aparelhos, numero) {
  return Object.values(aparelhos).filter((a) => a.frota === numero && a.status === "entregue");
}

export function pendencias({ frotas, aparelhos, divergencias = [] }, agora = Date.now()) {
  const ativas = Object.values(frotas).filter((f) => f.ativa !== false);
  const aps = Object.values(aparelhos).sort((a, b) => numCod(a.codigo) - numCod(b.codigo));
  const max = Math.max(0, ...aps.map((a) => numCod(a.codigo)));
  const faltando = [];
  for (let i = 1; i <= max; i++) if (!aparelhos["PBCEL-" + dois(i)]) faltando.push("PBCEL-" + dois(i));
  const porPlaca = {};
  ativas.forEach((f) => { if (f.placa) (porPlaca[f.placa] = porPlaca[f.placa] || []).push(f.numero); });
  const ms = (v) => (v?.toMillis ? v.toMillis() : new Date(v || 0).getTime());
  return [
    { chave: "divergencias", t: "Divergências da planilha", d: "Encontradas ao importar. Corrija no sistema e marque como resolvida.", itens: divergencias.map((x) => ({ texto: x.texto, id: x.id })) },
    { chave: "placa", t: "Placa repetida em mais de uma frota", d: "A mesma placa não pode estar em duas frotas.", itens: Object.entries(porPlaca).filter(([, v]) => v.length > 1).map(([p, v]) => `${p}: frotas ${v.join(", ")}`) },
    { chave: "relacao", t: "Frotas fora da relação de placas", d: "Frotas que não vieram na relação FROTA/PLACA. Confirme se são de outra operação.", itens: ativas.filter((f) => f.naRelacao === false).map((f) => `Frota ${f.numero}`) },
    { chave: "sem", t: "Frotas sem celular", d: "Frotas ativas sem nenhum aparelho entregue.", itens: ativas.filter((f) => !entreguesDaFrota(aparelhos, f.numero).length).map((f) => `Frota ${f.numero}`) },
    { chave: "dois", t: "Frotas com mais de um celular", d: "Confirme se é intencional ou se falta recolher um aparelho.", itens: ativas.filter((f) => entreguesDaFrota(aparelhos, f.numero).length > 1).map((f) => `Frota ${f.numero}: ${entreguesDaFrota(aparelhos, f.numero).map((a) => a.codigo).join(", ")}`) },
    { chave: "semPlaca", t: "Frotas com celular e sem placa", d: "Cadastre a placa na aba Frotas.", itens: ativas.filter((f) => !f.placa && entreguesDaFrota(aparelhos, f.numero).length).map((f) => `Frota ${f.numero}`) },
    { chave: "nome", t: "Entregues sem nome de quem recebeu", d: "Aparelhos entregues sem o nome registrado. Use \"Movimentar\" e informe o nome.", itens: aps.filter((a) => a.status === "entregue" && !a.recebedor).map((a) => `${a.codigo} (frota ${a.frota})`) },
    { chave: "indef", t: "Aparelhos sem localização definida", d: "Aparelhos que saíram de uma frota e ainda não se sabe onde estão. Use \"Movimentar\" quando souber.", itens: aps.filter((a) => a.status === "indefinido").map((a) => a.codigo) },
    { chave: "pulados", t: "Códigos pulados na sequência", d: "Aparelhos que podem existir mas não estão cadastrados.", itens: faltando },
    { chave: "reserva", t: "Configurados reservados há mais de 7 dias", d: "Aparelho separado para uma frota e ainda não entregue.", itens: aps.filter((a) => a.status === "configurado" && a.frota && agora - ms(a.atualizado) > 7 * 864e5).map((a) => `${a.codigo} → frota ${a.frota}`) }
  ];
}

// nome da ação gravada no histórico
export function nomeAcao(antes, depois) {
  if (!antes) return "Cadastro";
  if (depois.status === "entregue") {
    if (antes.status !== "entregue") return "Entrega";
    return depois.frota !== antes.frota ? "Troca de frota" : "Troca de quem está com o aparelho";
  }
  if (depois.status === "configurado" && antes.status === "entregue") return "Recolhido";
  return "Mudança de situação";
}

// confere uma movimentação antes de gravar; devolve o texto do erro ou ""
export function validarMovimento({ status, frota, recebedor, obs }, antes, frotas) {
  if (!STATUS[status]) return "Situação inválida.";
  if (status === "entregue" && !frota) return "Para marcar como entregue, informe a frota.";
  if (status === "entregue" && nomeLimpo(recebedor).length < 3) return "Informe para quem o aparelho foi entregue.";
  if (status === "extraviado" && !nomeLimpo(obs)) return "Para extraviado/roubado, descreva o ocorrido na observação.";
  if (frota && frotas[frota] && frotas[frota].ativa === false) return `A frota ${frota} está inativa.`;
  if (antes && status === antes.status && (frota || "") === (antes.frota || "") && nomeLimpo(recebedor) === (antes.recebedor || "")) return "Nada mudou.";
  return "";
}

// linhas do CSV no formato da planilha antiga
export function linhasExportacao(frotas, aparelhos) {
  const out = [["FROTA", "CÓDIGO DO CELULAR", "STATUS", "PLACA", "ENTREGUE PARA", "CONTRATO", "ATUALIZADO"]];
  Object.values(aparelhos).sort((a, b) => numCod(a.codigo) - numCod(b.codigo)).forEach((a) =>
    out.push([a.frota || (a.status === "configurado" ? "A DEF." : ""), a.codigo, STATUS[a.status].toUpperCase(), frotas[a.frota]?.placa || "", a.recebedor || "", a.contrato || CONTRATO, dataBR(a.atualizado)]));
  Object.values(frotas).filter((f) => f.ativa !== false && !Object.values(aparelhos).some((a) => a.frota === f.numero))
    .sort((a, b) => a.numero.localeCompare(b.numero, "pt", { numeric: true }))
    .forEach((f) => out.push([f.numero, "ESTÁ SEM CELULAR", "", f.placa || "", "", f.contrato || CONTRATO, ""]));
  return out;
}
export const csv = (rows) => "﻿" + rows.map((l) => l.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");

// "Adicionar em quantidade": lista colada FROTA<tab>PLACA comparada com o cadastro
export function planejarFrotas(texto, frotasAtuais = {}, substituir = false) {
  const r = { gravar: [], novas: [], atualizadas: [], iguais: [], conflitos: [], placaEmUso: [], invalidas: [], repetidas: [] };
  const vistas = new Set();
  // placa -> frota, considerando o cadastro e o que esta lista já vai gravar
  const donoPlaca = {};
  Object.values(frotasAtuais).forEach((f) => { if (f.placa && f.ativa !== false) donoPlaca[f.placa] = f.numero; });
  for (const { numero, placa } of lerFrotas(texto)) {
    if (!/^[A-Z0-9]{1,10}$/.test(numero) || (placa && !placaValida(placa))) { r.invalidas.push(`${numero || "?"} ${placa}`.trim()); continue; }
    if (vistas.has(numero)) { r.repetidas.push(numero); continue; }
    vistas.add(numero);
    const atual = frotasAtuais[numero];
    if (atual && (atual.placa || "") === placa) { r.iguais.push(numero); continue; }
    if (placa && donoPlaca[placa] && donoPlaca[placa] !== numero) { r.placaEmUso.push({ numero, placa, dona: donoPlaca[placa] }); continue; }
    if (atual && atual.placa && placa !== atual.placa && !substituir) { r.conflitos.push({ numero, atual: atual.placa, nova: placa }); continue; }
    if (atual && !placa) { r.iguais.push(numero); continue; } // lista sem placa não apaga a placa cadastrada
    if (atual?.placa) delete donoPlaca[atual.placa];
    if (placa) donoPlaca[placa] = numero;
    (atual ? r.atualizadas : r.novas).push(numero);
    r.gravar.push({ numero, placa });
  }
  return r;
}

// "Adicionar aparelhos em quantidade": FROTA<tab>CÓDIGO, e opcionalmente STATUS, PLACA e/ou nome de quem recebeu (em qualquer ordem)
export function planejarAparelhos(texto, aparelhosAtuais = {}, frotasAtuais = {}) {
  const r = { gravar: [], frotasNovas: [], semCelular: [], iguais: [], jaCadastrados: [], repetidos: [], invalidas: [], frotaOcupada: [], frotaDupla: [] };
  const vistos = new Set(), naLista = {};
  for (const linha of String(texto || "").split(/\r?\n/)) {
    if (!linha.trim()) continue;
    const c = linha.split(/\t|;/).map((x) => x.trim());
    if (/^frota$/i.test(c[0])) continue;                                  // cabeçalho
    const semFrota = /^A\s*DEF/i.test(c[0]) || c[0] === "" || c[0] === "-";
    const frota = semFrota ? "" : normFrota(c[0]);
    if (!/^PBCEL/i.test(c[1] || "")) {                                   // "ESTÁ SEM CELULAR", "NÃO TEM"...
      if (frota && /SEM|N[ÃA]O TEM/i.test(c[1] || "")) r.semCelular.push(frota); else r.invalidas.push(linha.trim());
      continue;
    }
    const codigo = normCodigo(c[1]);
    if (!codigoValido(codigo) || (frota && !/^[A-Z0-9]{1,10}$/.test(frota))) { r.invalidas.push(linha.trim()); continue; }
    let status = frota ? "entregue" : "configurado", recebedor = "";
    for (const extra of c.slice(2).filter(Boolean)) {
      if (/^CONFIG/i.test(extra)) status = "configurado";
      else if (/^ENTREG/i.test(extra)) status = frota ? "entregue" : "configurado";
      else if (placaValida(normPlaca(extra)) && !/\s/.test(extra)) continue; // placa: fica na frota
      else recebedor = nomeLimpo(extra);
    }
    if (status !== "entregue") recebedor = "";
    if (vistos.has(codigo)) { r.repetidos.push(codigo); continue; }
    vistos.add(codigo);
    const atual = aparelhosAtuais[codigo];
    if (atual) {
      if (atual.status === status && (atual.frota || "") === frota) r.iguais.push(codigo);
      else r.jaCadastrados.push({ codigo, agora: rotulo(atual.status, atual.frota), lista: rotulo(status, frota) });
      continue;
    }
    if (frota && !frotasAtuais[frota] && !r.frotasNovas.includes(frota)) r.frotasNovas.push(frota);
    if (status === "entregue") {
      const ocupada = entreguesDaFrota(aparelhosAtuais, frota).map((a) => a.codigo);
      if (ocupada.length) r.frotaOcupada.push({ frota, codigo, com: ocupada });
      if (naLista[frota]) r.frotaDupla.push({ frota, codigos: [naLista[frota], codigo] });
      naLista[frota] = naLista[frota] || codigo;
    }
    r.gravar.push({ codigo, status, frota, recebedor });
  }
  return r;
}
