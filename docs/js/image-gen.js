// Gem.AI · geração de imagens (Cloudflare Workers AI via Edge Function)
//
// A Groq NÃO gera imagem: o único modelo com visão (qwen/qwen3.8-27b) recebe
// imagem e devolve texto. Para criar imagem usamos um segundo provedor atrás de
// uma Edge Function própria:
//
//   navegador → gem-image → api.cloudflare.com/.../@cf/black-forest-labs/flux-1-schnell
//
// A chave (CF_API_TOKEN) e o CF_ACCOUNT_ID vivem em SECRETS do Supabase e nunca
// chegam ao navegador — mesma regra do GROQ_API_KEY. Sem os secrets a function
// responde `no_image_provider` e o app apenas avisa; nada quebra.
//
// Este módulo só monta a requisição e converte o base64 em Blob. O upload para o
// Storage é feito pelo fluxo normal de anexos (uploadAttachments), então a
// imagem herda RLS, download, partes e histórico sem nenhuma migration nova.

import { getConfig, getFunctionUrl, getSettings } from "./config.js";

/** Estilos prontos: só enriquecem o prompt, nada de mágica escondida. */
export const IMAGE_STYLES = [
  { id: "nenhum", label: "Sem estilo", suffix: "" },
  { id: "foto", label: "Foto realista", suffix: ", fotografia realista, luz natural, alta nitidez" },
  { id: "ilustracao", label: "Ilustração", suffix: ", ilustração digital, cores vivas, contorno limpo" },
  { id: "aquarela", label: "Aquarela", suffix: ", aquarela sobre papel, pinceladas suaves" },
  { id: "3d", label: "3D", suffix: ", render 3D, iluminação suave, octane render" },
  { id: "cartoon", label: "Cartoon", suffix: ", desenho cartoon, traço grosso, cores chapadas" },
  { id: "logotipo", label: "Logotipo", suffix: ", logotipo minimalista, fundo liso, vetorial" },
];

function imageHeaders() {
  const cfg = getConfig();
  const headers = {
    "Content-Type": "application/json",
    apikey: cfg.supabasePublishableKey,
    "x-gem-owner": localStorage.getItem("gem.owner") || "",
  };
  const token = (getSettings().chatToken || cfg.chatToken || "").trim();
  if (token) headers["x-gem-token"] = token;
  return headers;
}

/** URL da function `gem-image`, derivada da de `gem-chat`. */
export function imageFunctionUrl() {
  const base = getFunctionUrl();
  return base.replace(/\/gem-chat\/?$/, "/gem-image");
}

export function composePrompt(prompt, styleId = "nenhum", size = "1024x1024") {
  const clean = String(prompt || "").trim().slice(0, 900);
  if (!clean) throw new Error("Escreva o que você quer na imagem.");
  const style = IMAGE_STYLES.find((item) => item.id === styleId);
  const suffix = style?.suffix || "";
  // FLUX.1 schnell rejeita prompt acima de 2.048 caracteres.
  return {
    prompt: `${clean}${suffix}${size === "1024x1792" ? ", composição vertical" : size === "1792x1024" ? ", composição horizontal" : ""}`.slice(0, 1900),
    size,
  };
}

function base64ToBlob(dataUrl, type) {
  const comma = dataUrl.indexOf(",");
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: type || "image/png" });
}

/**
 * Gera a imagem e devolve um anexo pronto para o fluxo normal de envio:
 * { file, name, size, type, kind: "image", dataUrl, preview, note }.
 *
 * Erros são traduzidos para algo acionável; `error.code` distingue
 * `no_image_provider` (falta secret) de falha do provedor.
 */
export async function generateImage({ prompt, style = "nenhum", size = "1024x1024" }) {
  const config = getConfig();
  const body = composePrompt(prompt, style, size);

  let response;
  try {
    response = await fetch(imageFunctionUrl(), {
      method: "POST",
      headers: imageHeaders(),
      body: JSON.stringify(body),
    });
  } catch (error) {
    const wrapped = new Error(
      "Não foi possível falar com o Supabase para gerar a imagem. Verifique a conexão.",
    );
    wrapped.code = "network";
    throw wrapped;
  }

  const payload = await response.json().catch(() => ({}));

  if (!response.ok || payload?.error) {
    const code = payload?.code || `http_${response.status}`;
    const error = new Error(payload?.error || `Falha ao gerar a imagem (HTTP ${response.status}).`);
    error.code = code;
    if (code === "no_image_provider") {
      error.message =
        "A geração de imagens ainda não está ligada neste projeto.\n\n" +
        "Falta configurar os secrets CF_ACCOUNT_ID e CF_API_TOKEN no Supabase " +
        "(veja IMAGENS.md). O chat continua funcionando normalmente.";
    } else if (code === "invalid_token") {
      error.message = "Token de acesso do chat inválido. Confira em Configurações.";
    } else if (response.status === 429) {
      error.message =
        "Limite diário de geração atingido no provedor. " +
        "A cota grátis é de 10.000 neurons/dia (~173 imagens) e renova à meia-noite UTC.";
    }
    throw error;
  }

  const dataUrl = payload?.image;
  if (!dataUrl || !String(dataUrl).startsWith("data:image/")) {
    const error = new Error("O provedor respondeu sem imagem. Tente outro prompt.");
    error.code = "empty_image";
    throw error;
  }

  const mime = String(dataUrl).slice(5, String(dataUrl).indexOf(";"));
  const blob = base64ToBlob(dataUrl, mime);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const name = `imagem-${stamp}.${mime.includes("jpeg") ? "jpg" : "png"}`;
  const file = new File([blob], name, { type: blob.type });

  return {
    id: `gen-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    file,
    name,
    size: blob.size,
    type: blob.type,
    kind: "image",
    dataUrl,
    preview: dataUrl,
    imageMeta: { width: Number(payload?.width) || 1024, height: Number(payload?.height) || 1024 },
    generated: true,
    note: `Imagem gerada por IA (${payload?.provider || "flux-1-schnell"}) a partir de: "${body.prompt.slice(0, 80)}". ${config.maxImagesPerMessage ? "" : ""}`.trim(),
  };
}

/** Gera e devolve apenas a URL para download (usado no botão "Baixar"). */
export function downloadGenerated(attachment) {
  const link = document.createElement("a");
  link.href = attachment.dataUrl;
  link.download = attachment.name || "imagem.png";
  document.body.appendChild(link);
  link.click();
  link.remove();
}
