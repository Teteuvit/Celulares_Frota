// Servidor para abrir o site no próprio computador: npm start  ->  http://localhost:5501
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const tipos = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".jpg": "image/jpeg" };
const porta = Number(process.env.PORT) || 5501;

http.createServer((req, res) => {
  const pedido = req.url.split("?")[0];
  const nome = pedido === "/" ? "index.html" : decodeURIComponent(pedido.slice(1));
  // só entrega arquivos que estão diretamente na pasta public
  if (!fs.readdirSync(raiz).includes(nome)) { res.writeHead(404); return res.end("Não encontrado"); }
  res.writeHead(200, { "Content-Type": (tipos[path.extname(nome)] || "application/octet-stream") + "; charset=utf-8", "Cache-Control": "no-store" });
  fs.createReadStream(path.join(raiz, nome)).pipe(res);
}).listen(porta, "127.0.0.1", () => console.log("Abra http://localhost:" + porta + "  (Ctrl+C para parar)"));
