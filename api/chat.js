// Vercel Serverless Function: /api/chat
// 1. 速度優先：gemini-3.5-flash-lite (MINIMAL) 放第一位，避免觸發 Vercel 10 秒 504 超時
// 2. 總時間預算硬上限 8.5 秒（單次最多 4.2 秒），確保永遠喺 Vercel 殺線前優雅回傳

const MODEL_CASCADE = [
  { id: 'gemini-3.5-flash-lite', thinkingLevel: 'MINIMAL' },
  { id: 'gemini-helium', thinkingLevel: 'MINIMAL' },
  { id: 'gemini-3.8-flash', thinkingLevel: 'LOW' },
  { id: 'gemini-3.6-flash', thinkingLevel: 'LOW' }
];

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const rawKeys = process.env.GEMINI_API_KEY || '';
  const apiKeys = rawKeys.split(',').map(k => k.trim()).filter(Boolean);
  if (!apiKeys.length) {
    return res.status(500).json({ error: 'Server missing GEMINI_API_KEY' });
  }

  try {
    const { prompt } = req.body || {};
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Missing prompt' });
    }

    const reqStart = Date.now();
    const OVERALL_BUDGET_MS = 8500;
    const startKeyIdx = Math.floor(Math.random() * apiKeys.length);
    let lastStatus = 503;
    let lastDetail = '';

    for (let mIdx = 0; mIdx < MODEL_CASCADE.length; mIdx++) {
      const remaining = OVERALL_BUDGET_MS - (Date.now() - reqStart);
      if (remaining < 1200) break;

      const { id: upstreamModel, thinkingLevel } = MODEL_CASCADE[mIdx];

      for (let kOffset = 0; kOffset < apiKeys.length; kOffset++) {
        const innerRemaining = OVERALL_BUDGET_MS - (Date.now() - reqStart);
        if (innerRemaining < 1200) break;

        const apiKey = apiKeys[(startKeyIdx + kOffset) % apiKeys.length];
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), Math.min(4200, innerRemaining));

        try {
          const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(upstreamModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: prompt.slice(0, 6000) }] }],
                generationConfig: {
                  responseMimeType: 'application/json',
                  maxOutputTokens: 512,
                  thinkingConfig: { thinkingLevel }
                }
              })
            }
          );

          if (response.ok) {
            const data = await response.json();
            const parts = data?.candidates?.[0]?.content?.parts || [];
            const textPart = parts.find(p => p.text && !p.thought) || parts[0];
            const raw = textPart?.text || '';
            const cleaned = raw.replace(/```json|```/gi, '').trim();

            let parsed;
            try {
              parsed = JSON.parse(cleaned);
            } catch (_) {
              const match = cleaned.match(/\{[\s\S]*\}/);
              parsed = match ? JSON.parse(match[0]) : { reply: cleaned.slice(0, 140), delta: 3, forceGhost: false };
            }

            return res.status(200).json({
              reply: String(parsed.reply || '哈哈幾有趣喎～'),
              delta: Number(parsed.delta) || 0,
              forceGhost: Boolean(parsed.forceGhost),
              modelUsed: upstreamModel
            });
          }

          lastStatus = response.status;
          lastDetail = `[${upstreamModel}] ${await response.text()}`;
        } catch (err) {
          lastStatus = 504;
          lastDetail = `[${upstreamModel}] ${err.message || 'Timeout'}`;
        } finally {
          clearTimeout(timeoutId);
        }
      }
    }

    return res.status(lastStatus).json({
      error: 'All Gemini models busy',
      detail: lastDetail.slice(0, 300)
    });
  } catch (err) {
    return res.status(500).json({ error: 'Internal Server Error', detail: err.message });
  }
}
