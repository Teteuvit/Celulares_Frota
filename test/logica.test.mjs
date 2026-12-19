import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  normFrota, normCodigo, normPlaca, placaValida, lerFrotas, lerAparelhos, planejarImportacao,
  pendencias, nomeAcao, validarMovimento, linhasExportacao
} from "../public/logica.js";

// placas inventadas: dados reais ficam fora do código
const FROTAS = "FROTA\tPLACA\nAL-01\tAAA1A11\n152\tBBB2B22\n154\tCCC3C33\n174\tDDD4D44\n230\tEEE5E55\n206\tFFF6F66";
const APARELHOS = [
  "FROTA\tCÓDIGO\tSTATUS\tPLACA",
  "206\tESTÁ SEM CELULAR",
  "152\tPBCEL-20\tENTREGUE",
  "154\tPBCEL-20\tENTREGUE",
  "AL01\tPBCEL-31\tENTREGUE",
  "A DEF.\tPBCEL-34\tCONFIGURADO",
  "129\tPBCEL-41\tENTREGUE\tGGG7G77",
  "129\tPBCEL-42\tENTREGUE\tHHH8H88",
  "230\tPBCEL-61\tENTREGUE\tDDD4D44"
].join("\n");

test("normalização", () => {
  assert.equal(normFrota("AL-01"), "AL01");
  assert.equal(normFrota(" al 01 "), "AL01");
  assert.equal(normCodigo("pbcel 7"), "PBCEL-07");
  assert.equal(normCodigo("62"), "PBCEL-62");
  assert.equal(normPlaca("abc-1d23"), "ABC1D23");
  assert.ok(placaValida("ABC1D23") && placaValida("ABC1234"));
  assert.ok(!placaValida("AB1D234"));
});

test("leitura das planilhas", () => {
  assert.equal(lerFrotas(FROTAS).length, 6);
  assert.deepEqual(lerFrotas("AL-01 AAA1A11")[0], { numero: "AL01", placa: "AAA1A11" });
  const a = lerAparelhos(APARELHOS);
  assert.equal(a.length, 8);
  assert.deepEqual(a[0], { frota: "206", codigo: "", status: "entregue", placa: "" });
  assert.deepEqual(a[4], { frota: "", codigo: "PBCEL-34", status: "configurado", placa: "" });
});

test("importação aponta as divergências sem perder dados", () => {
  const p = planejarImportacao({ textoFrotas: FROTAS, textoAparelhos: APARELHOS });
  assert.deepEqual(p.aparelhos.map((a) => a.codigo), ["PBCEL-20", "PBCEL-31", "PBCEL-34", "PBCEL-41", "PBCEL-42", "PBCEL-61"]);
  assert.equal(p.aparelhos[0].frota, "152");
  assert.equal(p.divergencias.length, 3);
  assert.match(p.divergencias.join("|"), /PBCEL-20 aparece duas vezes/);
  assert.match(p.divergencias.join("|"), /Frota 129: a planilha de celulares traz duas placas/);
  assert.match(p.divergencias.join("|"), /Frota 230: .*DDD4D44 é da frota 174/);
  assert.equal(p.frotas.find((f) => f.numero === "129").placa, "GGG7G77");
  assert.deepEqual(p.relacao.sort(), ["152", "154", "174", "206", "230", "AL01"]);
});

test("importação não regrava o que já existe", () => {
  const p = planejarImportacao({
    textoFrotas: FROTAS, textoAparelhos: APARELHOS,
    frotasAtuais: { 152: { numero: "152", placa: "BBB2B22" } },
    aparelhosAtuais: { "PBCEL-20": {} }
  });
  assert.ok(!p.frotas.some((f) => f.numero === "152"));
  assert.ok(!p.aparelhos.some((a) => a.codigo === "PBCEL-20"));
});

test("pendências", () => {
  const frotas = { 1: { numero: "1", placa: "AAA1A11" }, 2: { numero: "2", placa: "AAA1A11" }, 3: { numero: "3", placa: "", naRelacao: false } };
  const aparelhos = {
    "PBCEL-01": { codigo: "PBCEL-01", status: "entregue", frota: "1", recebedor: "Ana" },
    "PBCEL-03": { codigo: "PBCEL-03", status: "entregue", frota: "1" },
    "PBCEL-04": { codigo: "PBCEL-04", status: "configurado", frota: "2", atualizado: new Date(2026, 0, 1) }
  };
  const p = Object.fromEntries(pendencias({ frotas, aparelhos }, new Date(2026, 0, 20).getTime()).map((x) => [x.chave, x.itens]));
  assert.deepEqual(p.placa, ["AAA1A11: frotas 1, 2"]);
  assert.deepEqual(p.relacao, ["Frota 3"]);
  assert.deepEqual(p.sem, ["Frota 2", "Frota 3"]);
  assert.deepEqual(p.dois, ["Frota 1: PBCEL-01, PBCEL-03"]);
  assert.deepEqual(p.nome, ["PBCEL-03 (frota 1)"]);
  assert.deepEqual(p.pulados, ["PBCEL-02"]);
  assert.deepEqual(p.reserva, ["PBCEL-04 → frota 2"]);
});

test("movimentação", () => {
  const antes = { status: "entregue", frota: "1", recebedor: "Ana" };
  assert.equal(nomeAcao(null, {}), "Cadastro");
  assert.equal(nomeAcao({ status: "configurado" }, { status: "entregue", frota: "1" }), "Entrega");
  assert.equal(nomeAcao(antes, { status: "entregue", frota: "2" }), "Troca de frota");
  assert.equal(nomeAcao(antes, { status: "entregue", frota: "1" }), "Troca de quem está com o aparelho");
  assert.equal(nomeAcao(antes, { status: "configurado", frota: "" }), "Recolhido");
  assert.match(validarMovimento({ status: "entregue", frota: "", recebedor: "Ana" }, null, {}), /informe a frota/);
  assert.match(validarMovimento({ status: "entregue", frota: "1", recebedor: "" }, null, {}), /para quem/);
  assert.match(validarMovimento({ status: "extraviado", frota: "", recebedor: "", obs: "" }, null, {}), /descreva/);
  assert.match(validarMovimento({ status: "entregue", frota: "9", recebedor: "Ana" }, null, { 9: { ativa: false } }), /inativa/);
  assert.equal(validarMovimento({ ...antes }, antes, {}), "Nada mudou.");
  assert.equal(validarMovimento({ status: "entregue", frota: "1", recebedor: "Bruno" }, antes, {}), "");
});

test("exportação no formato da planilha", () => {
  const rows = linhasExportacao(
    { 1: { numero: "1", placa: "AAA1A11" }, 2: { numero: "2", placa: "" } },
    { "PBCEL-02": { codigo: "PBCEL-02", status: "configurado", frota: "" }, "PBCEL-01": { codigo: "PBCEL-01", status: "entregue", frota: "1", recebedor: "Ana" } });
  assert.equal(rows[1][1], "PBCEL-01");
  assert.equal(rows[1][4], "Ana");
  assert.equal(rows[2][0], "A DEF.");
  assert.deepEqual(rows[3].slice(0, 2), ["2", "ESTÁ SEM CELULAR"]);
});

// confere a importação com as planilhas reais, se elas estiverem no computador (não vão para o GitHub)
const real = new URL("../dados-reais/", import.meta.url);
test("planilhas reais", { skip: !fs.existsSync(new URL("aparelhos.txt", real)) }, () => {
  const p = planejarImportacao({
    textoFrotas: fs.readFileSync(new URL("frotas.txt", real), "utf8"),
    textoAparelhos: fs.readFileSync(new URL("aparelhos.txt", real), "utf8")
  });
  assert.equal(p.aparelhos.length, 58);
  assert.equal(p.frotas.length, 79);
  assert.equal(p.divergencias.length, 3);
  assert.equal(p.invalidas.length, 0);
});

import { planejarFrotas } from "../public/logica.js";
test("adicionar frotas em quantidade", () => {
  const atuais = { 152: { numero: "152", placa: "BBB2B22" }, 154: { numero: "154", placa: "" }, 160: { numero: "160", placa: "CCC3C33" } };
  const texto = "AL-01\tAAA1A11\n152\tBBB2B22\n154\tDDD4D44\n160\tEEE5E55\n170\tCCC3C33\n171\tXYZ\n172\tFFF6F66\n172\tFFF6F66\n173";
  const r = planejarFrotas(texto, atuais);
  assert.deepEqual(r.novas, ["AL01", "172", "173"]);
  assert.deepEqual(r.atualizadas, ["154"]);
  assert.deepEqual(r.iguais, ["152"]);
  assert.deepEqual(r.conflitos, [{ numero: "160", atual: "CCC3C33", nova: "EEE5E55" }]);
  assert.deepEqual(r.placaEmUso, [{ numero: "170", placa: "CCC3C33", dona: "160" }]);
  assert.deepEqual(r.invalidas, ["171 XYZ"]);
  assert.deepEqual(r.repetidas, ["172"]);
  const s = planejarFrotas("160\tEEE5E55\n161\tCCC3C33", atuais, true);
  assert.deepEqual(s.atualizadas, ["160"]);
  assert.deepEqual(s.novas, ["161"]); // a placa antiga da 160 ficou livre
});

import { planejarAparelhos } from "../public/logica.js";
test("adicionar aparelhos em quantidade", () => {
  const atuais = { "PBCEL-01": { codigo: "PBCEL-01", status: "entregue", frota: "208" }, "PBCEL-02": { codigo: "PBCEL-02", status: "configurado", frota: "" } };
  const texto = [
    "FROTA\tCÓDIGO DO CELULAR",
    "206\tESTÁ SEM CELULAR", "216\tNÃO TEM",
    "208\tPBCEL-01", "204\tPBCEL-02",
    "152\tPBCEL-20", "154\tPBCEL-20",
    "AL-01\tPBCEL-31\tJoão da Silva",
    "A DEF.\tPBCEL-34",
    "232\tPBCEL-59\tCONFIGURADO",
    "129\tPBCEL-41\tENTREGUE\tAAA1A11", "129\tPBCEL-42",
    "208\tPBCEL-62",
    "99\tXPTO"
  ].join("\n");
  const r = planejarAparelhos(texto, atuais, { 152: {}, 208: {} });
  assert.deepEqual(r.semCelular, ["206", "216"]);
  assert.deepEqual(r.iguais, ["PBCEL-01"]);
  assert.equal(r.jaCadastrados[0].codigo, "PBCEL-02");
  assert.deepEqual(r.repetidos, ["PBCEL-20"]);
  assert.deepEqual(r.invalidas, ["99\tXPTO"]);
  assert.deepEqual(r.gravar, [
    { codigo: "PBCEL-20", status: "entregue", frota: "152", recebedor: "" },
    { codigo: "PBCEL-31", status: "entregue", frota: "AL01", recebedor: "João da Silva" },
    { codigo: "PBCEL-34", status: "configurado", frota: "", recebedor: "" },
    { codigo: "PBCEL-59", status: "configurado", frota: "232", recebedor: "" },
    { codigo: "PBCEL-41", status: "entregue", frota: "129", recebedor: "" },
    { codigo: "PBCEL-42", status: "entregue", frota: "129", recebedor: "" },
    { codigo: "PBCEL-62", status: "entregue", frota: "208", recebedor: "" }
  ]);
  assert.deepEqual(r.frotasNovas, ["AL01", "232", "129"]);
  assert.deepEqual(r.frotaDupla, [{ frota: "129", codigos: ["PBCEL-41", "PBCEL-42"] }]);
  assert.deepEqual(r.frotaOcupada, [{ frota: "208", codigo: "PBCEL-62", com: ["PBCEL-01"] }]);
});

import { STATUS as STATUS_LISTA } from "../public/logica.js";
test("situação 'sem localização definida'", () => {
  assert.equal(STATUS_LISTA.indefinido, "Sem localização definida");
  // aparelho recolhido numa troca, sem saber onde está: não exige frota nem nome
  assert.equal(validarMovimento({ status: "indefinido", frota: "", recebedor: "", obs: "" }, { status: "entregue", frota: "214", recebedor: "Ana" }, {}), "");
  const p = pendencias({ frotas: {}, aparelhos: { "PBCEL-33": { codigo: "PBCEL-33", status: "indefinido", frota: "" } } });
  assert.deepEqual(p.find((x) => x.chave === "indef").itens, ["PBCEL-33"]);
  const csvRows = linhasExportacao({}, { "PBCEL-33": { codigo: "PBCEL-33", status: "indefinido", frota: "" } });
  assert.equal(csvRows[1][0], "");
  assert.equal(csvRows[1][2], "SEM LOCALIZAÇÃO DEFINIDA");
});
