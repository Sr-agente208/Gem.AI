# Criar imagens no Gem.AI

Como ligar o botão **✨ Criar imagem** (Cloudflare Workers AI / FLUX).

> **Estado atual:** o código está publicado, mas a geração **só funciona depois** de vocês colocarem dois secrets no Supabase. Sem eles o app mostra um aviso claro e o chat continua normal.

---

## Por que Cloudflare e não Groq

A Groq **não gera imagens**. O único modelo com visão (`qwen/qwen3.8-27b`) recebe imagem e devolve **texto**. Para criar imagem é preciso um segundo provedor.

Comparação verificada em 24/11/2026:

| Provedor | Grátis | Depois | Veredito |
| --- | --- | --- | --- |
| **Cloudflare Workers AI** `@cf/black-forest-labs/flux-1-schnell` | 10.000 neurons/dia ≈ **173 imagens 1024²** | US$ 0,011/1.000 neurons | ✅ escolhido |
| Google Gemini (Nano Banana) | **não tem** na API | ~US$ 0,034/imagem | qualidade melhor, exige cartão |
| Pollinations | exige chave desde 2026 (401 sem key) | créditos Pollen | mudou, instável |
| Together / Fal / OpenAI | trial ou nada | US$ 0,01–0,08/imagem | pagos |

---

## Passo a passo (5 minutos)

### 1. Ativar Workers AI
Já feito no print que você mandou: `dash.cloudflare.com` → **Workers AI**. Só abrir a página já habilita a cota diária.

### 2. Pegar o **Account ID**
Na barra de endereço do painel aparece:

```
https://dash.cloudflare.com/8b8046xxxxxxxxxxxxxxxxxxxx/ai
                             ^^^^^^^^^^^^^^^^^^^^^^^^^^^ este é o Account ID
```

Ou: **Workers & Pages → Overview** → coluna direita, *Account ID* (botão de copiar).

### 3. Criar o **API Token**
1. Canto superior direito → **My Profile** (ícone de pessoa)
2. **API Tokens** → **Create Token**
3. **Create Custom Token**:
   - *Token name*: `gem-ai-images`
   - *Permissions*: **Account** · **Workers AI** · **Read**
   - *Account Resources*: sua conta
4. **Continue to summary** → **Create Token** → copie o valor (`cf_...`)

> O token aparece **uma vez só**. Se perder, gere outro.

### 4. Gravar os secrets no Supabase
Painel do Supabase → projeto `escola-de-jegues` → **Edge Functions → Secrets** (ou me mande os dois valores que eu gravo):

```
CF_ACCOUNT_ID = 8b8046xxxxxxxxxxxxxxxxxxxx
CF_API_TOKEN  = cf_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

Opcionais:

```
CF_IMAGE_MODEL = @cf/black-forest-labs/flux-1-schnell   # outro modelo, mesmo provedor
```

### 5. Publicar a function
A function `gem-image` já está no repositório (`supabase/functions/gem-image/index.ts`) e precisa ser publicada no Supabase — a `gem-chat` **não é tocada**.

### 6. Conferir
Abra a function no navegador (GET = diagnóstico, não gasta cota):

```
https://jikizafsbrclkfgoccha.supabase.co/functions/v1/gem-image
```

Resposta esperada:

```json
{ "ok": true, "provider": "cloudflare-workers-ai",
  "model": "@cf/black-forest-labs/flux-1-schnell",
  "configured": true, "missing": [] }
```

Depois: abra o app → toque em **✨** ao lado do clipe → escreva o prompt → **Gerar imagem**. A imagem aparece no tray de anexos; escreva o pedido e envie — ela é enviada junto e salva no Storage como qualquer anexo.

---

## Como funciona por dentro

```
[navegador] ✨ prompt + estilo
   → POST /functions/v1/gem-image        (apikey + x-gem-token + x-gem-owner)
   → Cloudflare /ai/run/@cf/black-forest-labs/flux-1-schnell
   → { image: "data:image/png;base64,..." }
   → uploadAttachments() → bucket privado gem-uploads
   → mensagem com kind="image" (RLS, histórico, download normais)
```

- **Nenhuma migration nova:** a imagem é um anexo comum.
- **A chave nunca vai ao navegador** — fica em secret da Edge Function, igual ao `GROQ_API_KEY`.
- **Limite de 3 imagens por mensagem** continua valendo (limite da Groq para visão). Se você gerar uma imagem e enviar com pedido de análise, ela conta nesse orçamento de **2.048 tokens por imagem**.
- **Prompt máximo:** 1.900 caracteres (o FLUX recusa acima de 2.048).

---

## Custos e limites

| Item | Valor |
| --- | --- |
| Cota grátis | 10.000 neurons/dia (renova 00:00 UTC) |
| ≈ imagens grátis | 173 por dia em 1024×1024, 4 steps |
| Acima da cota | US$ 0,011 / 1.000 neurons (~US$ 0,0006 por imagem) |
| Cartão de crédito | não exigido no plano Free |

Quando a cota do dia acaba, a function devolve **429** e o app avisa: *"Limite diário de geração atingido... renova à meia-noite UTC."*

---

## Troubleshooting

| Sintoma | Causa / solução |
| --- | --- |
| "A geração de imagens ainda não está ligada" | Faltam `CF_ACCOUNT_ID`/`CF_API_TOKEN`. O GET da function lista quais faltam em `missing` |
| `invalid_token` | O `x-gem-token` do app não bate com `GEM_CHAT_TOKEN` (Configurações → token do chat) |
| `A Cloudflare recusou: ... 401` | Token sem a permissão **Workers AI: Read**, ou de outra conta |
| `... 429` | Cota diária de neurons esgotada; renova 00:00 UTC |
| Imagem saiu com texto errado | Modelos rápidos erram letras. Peça menos texto na imagem ou use estilo "Logotipo" |
| Prompt ignorado em parte | FLUX.1 schnell é rápido e simples; descreva sujeito → cenário → estilo, em português mesmo |
| Imagem gerada não apareceu | Ela fica no **tray de anexos** até você enviar a mensagem (é o desenho escolhido: revisar antes) |

---

## Segurança

- `CF_API_TOKEN` e `CF_ACCOUNT_ID` **nunca** no `docs/` nem no navegador.
- Se o token vazar (print, chat, commit), **revogue** em *My Profile → API Tokens* e gere outro.
- Prompts vão para a Cloudflare. Não gere imagem com dados sensíveis de clientes.
- A imagem gerada é salva no bucket **privado** `gem-uploads`, com as mesmas policies RLS dos outros anexos.
