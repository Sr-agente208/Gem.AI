// Gem.AI · Edge Function `gem-image` — ponte para geração de imagens
//
// Por que uma function separada: a `gem-chat` (v10, proxy da Groq) fica
// intocada. A Groq não gera imagens; aqui falamos com a **Cloudflare Workers AI**
// (`@cf/black-forest-labs/flux-1-schnell`), que tem cota grátis recorrente de
// 10.000 neurons/dia (~173 imagens 1024² em 4 steps).
//
// Segredos (Supabase → Edge Functions → Secrets). NUNCA vão ao navegador:
//   CF_ACCOUNT_ID  — ID da conta Cloudflare (dash.cloudflare.com/<ID>/...)
//   CF_API_TOKEN   — token com permissão "Workers AI: Read"
//   GEM_CHAT_TOKEN — já existe; reaproveitado para autorizar o chat
//   CF_IMAGE_MODEL — opcional, default @cf/black-forest-labs/flux-1-schnell
//
// Sem CF_ACCOUNT_ID/CF_API_TOKEN a function responde
// { code: "no_image_provider" } e o app só avisa — o chat continua funcionando.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-gem-owner, x-gem-token",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

const DEFAULT_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const MAX_PROMPT = 1900; // FLUX.1 schnell rejeita > 2.048 caracteres
const SIZES = ["1024x1024", "1024x1792", "1792x1024"];

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function tokenOk(req: Request): boolean {
  const expected = (Deno.env.get("GEM_CHAT_TOKEN") || "").trim();
  if (!expected) return true; // sem token configurado, não bloqueia (igual à gem-chat)
  const provided = (req.headers.get("x-gem-token") || "").trim();
  return provided === expected;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  // GET = diagnóstico (não gera imagem, não consome cota).
  if (req.method === "GET") {
    const account = (Deno.env.get("CF_ACCOUNT_ID") || "").trim();
    const token = (Deno.env.get("CF_API_TOKEN") || "").trim();
    return json({
      ok: true,
      function: "gem-image",
      provider: "cloudflare-workers-ai",
      model: Deno.env.get("CF_IMAGE_MODEL") || DEFAULT_MODEL,
      configured: Boolean(account && token),
      missing: [
        !account ? "CF_ACCOUNT_ID" : "",
        !token ? "CF_API_TOKEN" : "",
      ].filter(Boolean),
      sizes: SIZES,
      token_required: Boolean((Deno.env.get("GEM_CHAT_TOKEN") || "").trim()),
      docs: "IMAGENS.md",
    });
  }

  if (req.method !== "POST") return json({ error: "Método não suportado." }, 405);
  if (!tokenOk(req)) {
    return json({ error: "Token de acesso inválido.", code: "invalid_token" }, 401);
  }

  const account = (Deno.env.get("CF_ACCOUNT_ID") || "").trim();
  const token = (Deno.env.get("CF_API_TOKEN") || "").trim();
  const model = (Deno.env.get("CF_IMAGE_MODEL") || DEFAULT_MODEL).trim();

  // Provedor não configurado: resposta clara, sem erro 500.
  if (!account || !token) {
    return json(
      {
        error: "Geração de imagens não configurada neste projeto.",
        code: "no_image_provider",
        missing: [
          !account ? "CF_ACCOUNT_ID" : "",
          !token ? "CF_API_TOKEN" : "",
        ].filter(Boolean),
      },
      503,
    );
  }

  let payload: { prompt?: unknown; size?: unknown; steps?: unknown };
  try {
    payload = await req.json();
  } catch {
    return json({ error: "Corpo da requisição não é um JSON válido." }, 400);
  }

  const prompt = String(payload?.prompt || "").trim();
  if (!prompt) return json({ error: "Envie um prompt para gerar a imagem." }, 400);
  if (prompt.length > MAX_PROMPT) {
    return json(
      { error: `Prompt muito longo (${prompt.length}). O limite do modelo é ${MAX_PROMPT} caracteres.` },
      400,
    );
  }

  const size = SIZES.includes(String(payload?.size)) ? String(payload.size) : "1024x1024";
  const [width, height] = size.split("x").map((n) => Number(n));
  const steps = Math.min(8, Math.max(1, Number(payload?.steps) || 4));

  const url =
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}` +
    `/ai/run/${model}`;

  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt, steps, width, height }),
    });
  } catch (error) {
    return json(
      { error: "Não foi possível alcançar a Cloudflare. Tente de novo.", detail: String(error) },
      502,
    );
  }

  const raw = await upstream.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    /* resposta não-JSON: tratada abaixo */
  }

  if (!upstream.ok || parsed?.success === false) {
    const detail =
      parsed?.errors?.[0]?.message || parsed?.error || raw.slice(0, 300) || "erro desconhecido";
    // 429 = cota diária de neurons esgotada; repassamos como 429 para o app
    // avisar que renova à meia-noite UTC.
    const status = upstream.status === 429 ? 429 : 502;
    return json(
      { error: `A Cloudflare recusou a geração: ${detail}`, code: "provider_error", upstream: upstream.status },
      status,
    );
  }

  // flux-1-schnell devolve { result: { image: "<base64>" } }
  const b64 = parsed?.result?.image || parsed?.image;
  if (typeof b64 !== "string" || b64.length < 100) {
    return json({ error: "O provedor não devolveu imagem.", code: "empty_image" }, 502);
  }

  return json({
    image: `data:image/png;base64,${b64}`,
    provider: "cloudflare/flux-1-schnell",
    model,
    width,
    height,
    steps,
    prompt,
  });
});
